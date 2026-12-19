"""Binance USDⓈ-M market stream. History is filled through REST."""

from __future__ import annotations

import json
import logging
import math
import threading
import time
from contextlib import suppress
from decimal import Decimal
from typing import NamedTuple

import websocket

from kline_data import DailyBar

WS_URL = "wss://fstream.binance.com/market/stream"
MAX_EVENT_AGE_MS = 15_000
ACK_TIMEOUT = 10
SILENCE_TIMEOUT = 30
FLUSH_SEC = 0.5
SUBSCRIPTION_CHECK_SEC = 2
QUOTE_SUBSCRIPTION_SEC = 180
QUOTE_SUBSCRIPTION_LIMIT = 120
_LOG = logging.getLogger(__name__)
_LOCK = threading.Lock()
_connection_at = 0
_quotes: dict[str, dict] = {}
_quote_requests: dict[str, float] = {}


class StreamBar(NamedTuple):
    symbol: str
    interval: str
    bar: DailyBar
    event_at: int
    received_at: int
    closed: bool


def connection_started_at() -> int:
    return _connection_at


def connected() -> bool:
    return bool(connection_started_at())


def latest_quote(symbol: str, max_age: float | None = 15.0) -> dict | None:
    with _LOCK:
        quote = _quotes.get(symbol.upper())
    if not quote:
        return None
    age_ms = int(time.time() * 1000) - quote["updated_at"]
    live = _connection_at == quote["connection_at"] and -5000 <= age_ms <= (
        MAX_EVENT_AGE_MS if max_age is None else max_age * 1000
    )
    if not live and max_age is not None:
        return None
    return {
        **{key: value for key, value in quote.items() if key != "connection_at"},
        "state": "live" if live else "delayed",
        "source": "websocket" if live else "cache",
    }


def _record_quote(symbol: str, payload: dict, event_at: int, connection_at: int) -> None:
    last, open_, high, low, volume, amount = (float(payload[key]) for key in ("c", "o", "h", "l", "v", "q"))
    if not all(math.isfinite(value) for value in (last, open_, high, low, volume, amount)):
        raise ValueError("invalid ticker values")
    quote = {
        "code": symbol,
        "name": symbol[:-4] if symbol.endswith("USDT") else symbol,
        "price": last,
        "change": last - open_,
        "pct": ((last - open_) / open_ * 100) if open_ else 0.0,
        "open": open_,
        "prev_close": open_,
        "high": high,
        "low": low,
        "volume": volume,
        "amount": amount,
        "amplitude": ((high - low) / open_ * 100) if open_ else None,
        "time": "",
        "updated_at": event_at,
        "connection_at": connection_at,
    }
    with _LOCK:
        current = _quotes.get(symbol)
        if not current or current["updated_at"] <= event_at:
            _quotes[symbol] = quote


def note_quotes(symbols: list[str]) -> None:
    now = time.monotonic()
    with _LOCK:
        for symbol in symbols:
            symbol = symbol.upper()
            if len(symbol) <= 40 and symbol.replace("_", "").isalnum():
                _quote_requests.pop(symbol, None)
                _quote_requests[symbol] = now
        while len(_quote_requests) > QUOTE_SUBSCRIPTION_LIMIT:
            _quote_requests.pop(next(iter(_quote_requests)))


def _streams(pairs: list[tuple[str, str]]) -> set[str]:
    pairs = [(symbol.lower(), interval) for symbol, interval in pairs
             if len(symbol) <= 40 and symbol.replace("_", "").isalnum()]
    with _LOCK:
        cutoff = time.monotonic() - QUOTE_SUBSCRIPTION_SEC
        for symbol in [symbol for symbol, stamp in _quote_requests.items() if stamp < cutoff]:
            _quote_requests.pop(symbol)
        quotes = {symbol.lower() for symbol in _quote_requests}
    names = {f"{symbol}@kline_{interval}" for symbol, interval in pairs}
    names.update(f"{symbol}@miniTicker" for symbol in quotes.union(symbol for symbol, _ in pairs))
    return names


def _apply_message(message: dict, pending: dict, connection_at: int) -> bool:
    payload = message.get("data", message)
    if not isinstance(payload, dict) or payload.get("e") not in ("kline", "24hrMiniTicker"):
        return False
    received_at = int(time.time() * 1000)
    event_at = int(payload["E"])
    if not -5000 <= received_at - event_at <= MAX_EVENT_AGE_MS:
        return False
    symbol = str(payload["s"]).upper()
    if not symbol:
        return False
    if payload["e"] == "24hrMiniTicker":
        _record_quote(symbol, payload, event_at, connection_at)
        return True

    candle = payload["k"]
    values = [Decimal(candle[key]) for key in ("o", "h", "l", "c", "v", "q")]
    if not all(value.is_finite() for value in values):
        raise ValueError("invalid kline values")
    interval = str(candle["i"])
    bar = DailyBar(
        open_time_ms=int(candle["t"]),
        open=values[0],
        high=values[1],
        low=values[2],
        close=values[3],
        volume=values[4],
        close_time_ms=int(candle["T"]),
        quote_volume=values[5],
        trades=int(candle["n"]),
    )
    key = (symbol, interval, bar.open_time_ms)
    current = pending.get(key)
    closed = candle["x"] is True
    if not current or (closed, event_at) >= (current.closed, current.event_at):
        pending[key] = StreamBar(symbol, interval, bar, event_at, received_at, closed)
    return True


def _run_connection(sock, store, connection_at: int) -> None:
    requested: set[str] = set()
    awaiting: dict[int, float] = {}
    pending: dict[tuple[str, str, int], StreamBar] = {}
    ident = 0
    next_sync = 0.0
    last_valid = last_flush = time.monotonic()
    try:
        while True:
            now = time.monotonic()
            if now - last_valid > SILENCE_TIMEOUT:
                raise TimeoutError("no valid Binance market events")
            if any(now - sent > ACK_TIMEOUT for sent in awaiting.values()):
                raise TimeoutError("Binance subscription acknowledgement timed out")

            if now >= next_sync:
                wanted = _streams(store.hot_pairs())
                for method, streams in (("UNSUBSCRIBE", requested - wanted), ("SUBSCRIBE", wanted - requested)):
                    names = sorted(streams)
                    for offset in range(0, len(names), 80):
                        batch = names[offset : offset + 80]
                        ident += 1
                        sock.send(json.dumps({"method": method, "params": batch, "id": ident}))
                        awaiting[ident] = now
                requested = wanted
                next_sync = now + SUBSCRIPTION_CHECK_SEC

            if pending and now - last_flush >= FLUSH_SEC:
                store.save_stream_bars(list(pending.values()), connection_at)
                pending.clear()
                last_flush = now

            try:
                raw = sock.recv()
            except websocket.WebSocketTimeoutException:
                continue
            if not raw:
                raise ConnectionError("Binance market stream closed")
            try:
                message = json.loads(raw)
                if not isinstance(message, dict):
                    continue
                if "code" in message or message.get("error"):
                    raise ConnectionError(f"Binance rejected a subscription: {message}")
                if "id" in message:
                    ack = awaiting.pop(message["id"], None)
                    if ack is not None and ("result" not in message or message["result"] is not None):
                        raise ConnectionError(f"unexpected Binance subscription response: {message}")
                    continue
                if _apply_message(message, pending, connection_at):
                    last_valid = time.monotonic()
            except (KeyError, TypeError, ValueError, ArithmeticError) as exc:
                _LOG.debug("Ignoring malformed Binance market message: %s", exc)
    finally:
        if pending:
            store.save_stream_bars(list(pending.values()), connection_at)


def start(store) -> None:
    def loop() -> None:
        global _connection_at
        delay = 1
        while True:
            sock = None
            started = time.monotonic()
            try:
                sock = websocket.create_connection(WS_URL, timeout=10)
                sock.settimeout(1)
                _connection_at = int(time.time() * 1000)
                _run_connection(sock, store, _connection_at)
            except Exception as exc:
                _LOG.warning("Binance market stream disconnected (%s). Reconnecting in %ss.", exc, delay)
            finally:
                _connection_at = 0
                if sock is not None:
                    with suppress(websocket.WebSocketException, OSError):
                        sock.close(timeout=1)
            time.sleep(delay)
            delay = 1 if time.monotonic() - started > 60 else min(delay * 2, 30)

    threading.Thread(target=loop, name="firstmap-binance-ws", daemon=True).start()

"""Binance USDT-M futures klines: interval probing and paginated fetch."""

from __future__ import annotations

import math
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from queue import Empty, LifoQueue
from typing import Any, Dict, List, Mapping, Optional, Sequence

import requests

from kline_data import DailyBar, parse_klines

FAPI = "https://fapi.binance.com"
KLINE_PATH = "/fapi/v1/klines"
EXCHANGE_INFO_PATH = "/fapi/v1/exchangeInfo"
TIMEOUT = (3.05, 6)
HTTP_POOL_SIZE = 6
EXCHANGE_INFO_TTL = 900
KLINE_LIMIT = 1500
SYMBOL = "BTCUSDT"

# Probe this list against the live API; unsupported values are dropped.
INTERVAL_CANDIDATES = (
    "1m",
    "5m",
    "15m",
    "1h",
    "4h",
    "1d",
    "1w",
)

UNIT_MS = {
    "s": 1_000,
    "m": 60_000,
    "h": 3_600_000,
    "d": 86_400_000,
    "w": 7 * 86_400_000,
    "M": 30 * 86_400_000,
}

UNIT_LABELS = {
    "s": "秒",
    "m": "分钟",
    "h": "小时",
    "d": "天",
    "w": "周",
    "M": "月",
}

MAX_PROFILE_BARS = 15_000
MAX_PROFILE_REQUESTS = 10


class FuturesKlineError(RuntimeError):
    pass


def split_interval(interval: str) -> tuple[int, str]:
    if not interval or interval[-1] not in UNIT_MS:
        raise ValueError(f"无法解析周期: {interval}")
    return int(interval[:-1]), interval[-1]


def interval_to_ms(interval: str) -> int:
    qty, unit = split_interval(interval)
    return qty * UNIT_MS[unit]


def interval_label(interval: str) -> str:
    qty, unit = split_interval(interval)
    return f"{qty}{UNIT_LABELS[unit]}"


PERIOD_TAB_LABELS = {
    "1m": "1分",
    "3m": "3分",
    "5m": "5分",
    "15m": "15分",
    "30m": "30分",
    "1h": "60分",
    "2h": "2时",
    "3h": "3时",
    "4h": "4时",
    "6h": "6时",
    "8h": "8时",
    "12h": "12时",
    "1d": "日线",
    "3d": "3日",
    "1w": "周线",
    "1M": "月线",
}


def period_tab_label(interval: str) -> str:
    return PERIOD_TAB_LABELS.get(interval, interval_label(interval))


PREFERRED_USDT_SYMBOLS = (
    "BTCUSDT",
    "ETHUSDT",
    "BNBUSDT",
    "SOLUSDT",
    "XRPUSDT",
    "DOGEUSDT",
)


def parse_usdtm_usdt_symbols(payload: Any) -> List[str]:
    """Trading USDT-quoted symbols on USD-M futures."""
    items = payload.get("symbols") if isinstance(payload, Mapping) else None
    if not isinstance(items, list):
        return []
    found: List[str] = []
    seen = set()
    for item in items:
        if not isinstance(item, Mapping):
            continue
        symbol = str(item.get("symbol") or "").strip().upper()
        if not symbol or symbol in seen:
            continue
        quote = str(item.get("quoteAsset") or "").strip().upper()
        if quote != "USDT":
            continue
        status = str(item.get("status") or item.get("contractStatus") or "TRADING").upper()
        if status != "TRADING":
            continue
        seen.add(symbol)
        found.append(symbol)
    preferred = {name: index for index, name in enumerate(PREFERRED_USDT_SYMBOLS)}
    found.sort(
        key=lambda name: (
            0 if name in preferred else 1,
            preferred.get(name, 0),
            1 if "_" in name else 0,
            name,
        )
    )
    return found


def parse_tick_size(payload: Any, symbol: str = SYMBOL) -> Decimal:
    symbols = payload.get("symbols") if isinstance(payload, Mapping) else None
    if not isinstance(symbols, list):
        return Decimal("0.1")
    wanted = symbol.upper()
    for item in symbols:
        if not isinstance(item, Mapping):
            continue
        if str(item.get("symbol", "")).upper() != wanted:
            continue
        for filt in item.get("filters") or []:
            if isinstance(filt, Mapping) and filt.get("filterType") == "PRICE_FILTER":
                raw = filt.get("tickSize")
                if raw not in (None, ""):
                    return Decimal(str(raw))
    return Decimal("0.1")


def choose_profile_interval(
    available: Sequence[str],
    display_interval: str,
    start_ms: int,
    end_ms: int,
    max_bars: int = MAX_PROFILE_BARS,
    max_requests: int = MAX_PROFILE_REQUESTS,
    limit_per_request: int = KLINE_LIMIT,
) -> str:
    """Pick the finest interval that can cover the window within request budget."""
    if not available:
        return display_interval
    span = max(int(end_ms) - int(start_ms), 1)
    display_ms = interval_to_ms(display_interval)
    candidates = [iv for iv in available if interval_to_ms(iv) <= display_ms]
    if not candidates:
        return display_interval
    candidates.sort(key=interval_to_ms)
    for interval in candidates:
        step = interval_to_ms(interval)
        bars = max(1, math.ceil(span / step))
        requests_needed = math.ceil(bars / limit_per_request)
        if bars <= max_bars and requests_needed <= max_requests:
            return interval
    return display_interval


class FuturesKlineClient:
    def __init__(
        self,
        session: Optional[requests.Session] = None,
        base_url: str = FAPI,
    ) -> None:
        self._sessions: LifoQueue[requests.Session] = LifoQueue()
        sessions = [session] if session is not None else [requests.Session() for _ in range(HTTP_POOL_SIZE)]
        for item in sessions:
            item.headers.setdefault("User-Agent", "FirstMap/1.0")
            self._sessions.put_nowait(item)
        self.base_url = base_url.rstrip("/")
        self._exchange_lock = threading.Lock()
        self._exchange_updated = 0.0
        self._exchange_retry = 0.0
        self._rate_lock = threading.Lock()
        self._retry_at = 0.0
        self._intervals: Optional[List[str]] = None
        self._tick_sizes: Dict[str, Decimal] = {}
        self._usdt_symbols: Optional[List[str]] = None

    def get_json(self, path: str, params: Optional[Dict[str, Any]] = None) -> Any:
        try:
            session = self._sessions.get(timeout=2)
        except Empty as exc:
            raise FuturesKlineError("行情请求繁忙，请稍后重试") from exc
        try:
            with self._rate_lock:
                if time.monotonic() < self._retry_at:
                    raise FuturesKlineError("币安 REST 正在限流退避")
            with session.get(self.base_url + path, params=params, timeout=TIMEOUT) as response:
                if response.status_code in (418, 429):
                    try:
                        delay = float(response.headers["Retry-After"])
                    except (KeyError, ValueError):
                        delay = 120 if response.status_code == 418 else 30
                    with self._rate_lock:
                        self._retry_at = max(self._retry_at, time.monotonic() + max(1, delay))
                if response.status_code >= 400:
                    raise FuturesKlineError(
                        f"接口 {path} 失败 ({response.status_code}): {response.text[:180]}"
                    )
                return response.json()
        finally:
            self._sessions.put_nowait(session)

    def probe_intervals(
        self,
        symbol: str = SYMBOL,
        candidates: Sequence[str] = INTERVAL_CANDIDATES,
    ) -> List[str]:
        if self._intervals is not None:
            return list(self._intervals)

        def check(interval: str) -> Optional[str]:
            try:
                payload = self.get_json(
                    KLINE_PATH,
                    params={"symbol": symbol, "interval": interval, "limit": 1},
                )
            except (FuturesKlineError, requests.RequestException):
                return None
            if isinstance(payload, list):
                return interval
            return None

        found: List[str] = []
        with ThreadPoolExecutor(max_workers=8) as pool:
            for interval in pool.map(check, candidates):
                if interval:
                    found.append(interval)
        found.sort(key=interval_to_ms)
        self._intervals = found
        return list(found)

    def fetch_tick_size(self, symbol: str = SYMBOL) -> Decimal:
        key = symbol.upper()
        if key not in self._tick_sizes:
            self.list_usdt_symbols()
        return self._tick_sizes.get(key, Decimal("0.1"))

    def cached_tick_size(self, symbol: str) -> Decimal | None:
        return self._tick_sizes.get(symbol.upper())

    def cached_usdt_symbols(self) -> list[str]:
        return list(self._usdt_symbols or ())

    def list_usdt_symbols(self) -> List[str]:
        with self._exchange_lock:
            now = time.monotonic()
            if now - self._exchange_updated < EXCHANGE_INFO_TTL and self._usdt_symbols is not None:
                return self.cached_usdt_symbols()
            if now < self._exchange_retry:
                return self.cached_usdt_symbols() or list(PREFERRED_USDT_SYMBOLS)
            try:
                payload = self.get_json(EXCHANGE_INFO_PATH)
                symbols = parse_usdtm_usdt_symbols(payload)
                if not symbols:
                    raise FuturesKlineError("币安未返回可交易的 U 本位合约")
            except (FuturesKlineError, OSError, ValueError):
                self._exchange_retry = time.monotonic() + 30
                if self._usdt_symbols is not None:
                    return self.cached_usdt_symbols()
                raise
            wanted = set(symbols)
            ticks = {}
            for item in payload["symbols"]:
                if not isinstance(item, Mapping):
                    continue
                name = str(item.get("symbol") or "").strip().upper()
                if name in wanted:
                    ticks[name] = parse_tick_size({"symbols": [item]}, name)
            self._tick_sizes = ticks
            self._usdt_symbols = symbols if SYMBOL in wanted else [SYMBOL, *symbols]
            self._exchange_updated = time.monotonic()
            return self.cached_usdt_symbols()

    def fetch_klines(
        self,
        symbol: str,
        interval: str,
        limit: int = 240,
        start_time: Optional[int] = None,
        end_time: Optional[int] = None,
    ) -> List[DailyBar]:
        params: Dict[str, Any] = {
            "symbol": symbol,
            "interval": interval,
            "limit": max(1, min(int(limit), KLINE_LIMIT)),
        }
        if start_time is not None:
            params["startTime"] = int(start_time)
        if end_time is not None:
            params["endTime"] = int(end_time)
        payload = self.get_json(KLINE_PATH, params=params)
        return parse_klines(payload)

    def fetch_klines_range(
        self,
        symbol: str,
        interval: str,
        start_ms: int,
        end_ms: int,
        max_bars: int = MAX_PROFILE_BARS,
    ) -> List[DailyBar]:
        step = interval_to_ms(interval)
        cursor = int(start_ms)
        stop = int(end_ms)
        by_time: Dict[int, DailyBar] = {}
        while cursor <= stop and len(by_time) < max_bars:
            page_limit = min(KLINE_LIMIT, max_bars - len(by_time))
            batch = self.fetch_klines(
                symbol,
                interval,
                limit=page_limit,
                start_time=cursor,
                end_time=stop,
            )
            if not batch:
                break
            for bar in batch:
                if start_ms <= bar.open_time_ms <= stop:
                    by_time[bar.open_time_ms] = bar
            last_open = batch[-1].open_time_ms
            nxt = last_open + step
            if nxt <= cursor:
                break
            cursor = nxt
            if len(batch) < page_limit:
                break
        return sorted(by_time.values(), key=lambda bar: bar.open_time_ms)

    def _profile_bars(
        self,
        symbol: str,
        interval: str,
        intervals: Sequence[str],
        display: Sequence[DailyBar],
    ) -> tuple[str, List[DailyBar]]:
        if not display:
            return interval, []
        start_ms = display[0].open_time_ms
        end_ms = display[-1].close_time_ms
        profile_interval = choose_profile_interval(
            intervals, interval, start_ms, end_ms
        )
        if profile_interval == interval:
            return profile_interval, list(display)
        fine = self.fetch_klines_range(
            symbol, profile_interval, start_ms, end_ms
        )
        if not fine:
            return interval, list(display)
        return profile_interval, fine

    def load_chart(
        self,
        symbol: str = SYMBOL,
        interval: str = "15m",
        limit: int = 240,
        profile: bool = True,
    ) -> Dict[str, Any]:
        symbols = self.list_usdt_symbols()
        intervals = self.probe_intervals(symbol)
        if interval not in intervals:
            interval = intervals[0] if intervals else interval
        tick_size = self.fetch_tick_size(symbol)
        display = self.fetch_klines(symbol, interval, limit=limit)
        if not display:
            raise FuturesKlineError(f"{symbol} {interval} 没有返回 K 线")
        if profile:
            profile_interval, fine = self._profile_bars(
                symbol, interval, intervals, display
            )
        else:
            profile_interval, fine = interval, list(display)
        return {
            "symbol": symbol,
            "interval": interval,
            "intervals": intervals,
            "tick_size": tick_size,
            "display_bars": display,
            "fine_bars": fine,
            "profile_interval": profile_interval,
            "symbols": symbols,
        }

    def load_history(
        self,
        symbol: str,
        interval: str,
        before_ms: int,
        limit: int = 1500,
    ) -> Dict[str, Any]:
        intervals = self.probe_intervals(symbol)
        if interval not in intervals:
            interval = intervals[0] if intervals else interval
        display = self.fetch_klines(
            symbol,
            interval,
            limit=limit,
            end_time=int(before_ms) - 1,
        )
        display = [bar for bar in display if bar.open_time_ms < int(before_ms)]
        if not display:
            return {
                "symbol": symbol,
                "interval": interval,
                "display_bars": [],
                "fine_bars": [],
                "profile_interval": interval,
                "exhausted": True,
            }
        profile_interval, fine = self._profile_bars(symbol, interval, intervals, display)
        return {
            "symbol": symbol,
            "interval": interval,
            "display_bars": display,
            "fine_bars": fine,
            "profile_interval": profile_interval,
            "exhausted": len(display) < max(1, min(int(limit), KLINE_LIMIT)),
        }

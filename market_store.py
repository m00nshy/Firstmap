"""Local candle storage and bounded REST recovery for Binance market data."""

from __future__ import annotations

import logging
import sqlite3
import sys
import threading
import time
from collections import defaultdict
from contextlib import closing
from decimal import Decimal

import accounts
import binance_ws
from futures_klines import FuturesKlineError, choose_profile_interval, interval_to_ms
from kline_data import DailyBar

DISPLAY_INTERVALS = ("1m", "5m", "15m", "1h", "4h", "1d", "1w")
KEEP = 1500
STORE_CAP = 25000
HOT_SEC = 6 * 3600
REST_REFRESH_SEC = 20
_PROFILE_REFRESH_MS = 15_000
_LOG = logging.getLogger(__name__)
_LOCK = threading.Lock()
_REFRESH_LOCK = threading.Lock()
_refreshing: set[tuple[str, str]] = set()
_failures: dict[tuple[str, str], tuple[float, int]] = {}
_started = False
_watch_loaded_at = 0.0
_watch_codes: list[str] = []


def normalize_interval(interval: str) -> str:
    text = str(interval or "").strip()
    return text if text in DISPLAY_INTERVALS else "15m"


def _now_ms() -> int:
    return int(time.time() * 1000)


def _connect() -> sqlite3.Connection:
    folder = accounts.data_dir()
    folder.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(folder / "market.sqlite3")
    conn.row_factory = sqlite3.Row
    return conn


def init() -> None:
    with _LOCK, closing(_connect()) as conn, conn:
        conn.executescript(
            """
            create table if not exists bars (
              symbol text not null,
              interval text not null,
              open_time integer not null,
              open text not null,
              high text not null,
              low text not null,
              close text not null,
              volume text not null,
              close_time integer not null,
              quote_volume text not null,
              trades integer not null,
              primary key (symbol, interval, open_time)
            );
            create table if not exists seen (
              symbol text not null,
              interval text not null,
              seen_at real not null,
              fetched_at real not null default 0,
              primary key (symbol, interval)
            );
            """
        )
        conn.execute("begin immediate")
        for table, columns in (
            ("bars", ("observed_at", "final")),
            ("seen", ("rest_at", "rest_limit", "ws_at", "ws_received_at", "repair_at", "repair_from")),
        ):
            existing = {row["name"] for row in conn.execute(f"pragma table_info({table})")}
            for column in columns:
                if column not in existing:
                    conn.execute(f"alter table {table} add column {column} integer not null default 0")


def note(symbol: str, interval: str) -> None:
    with _LOCK, closing(_connect()) as conn, conn:
        conn.execute(
            """
            insert into seen (symbol, interval, seen_at)
            values (?, ?, ?)
            on conflict(symbol, interval) do update set seen_at = excluded.seen_at
            """,
            (symbol.upper(), normalize_interval(interval), time.time()),
        )


def _bar_from_row(row: sqlite3.Row) -> DailyBar:
    return DailyBar(
        open_time_ms=int(row["open_time"]),
        open=Decimal(row["open"]),
        high=Decimal(row["high"]),
        low=Decimal(row["low"]),
        close=Decimal(row["close"]),
        volume=Decimal(row["volume"]),
        close_time_ms=int(row["close_time"]),
        quote_volume=Decimal(row["quote_volume"]),
        trades=int(row["trades"]),
    )


def _recent(conn: sqlite3.Connection, symbol: str, interval: str, limit: int) -> list[DailyBar]:
    rows = conn.execute(
        """
        select * from bars where symbol = ? and interval = ?
        order by open_time desc limit ?
        """,
        (symbol, interval, limit),
    ).fetchall()
    return [_bar_from_row(row) for row in reversed(rows)]


def read_recent(symbol: str, interval: str, limit: int) -> list[DailyBar]:
    with _LOCK, closing(_connect()) as conn:
        return _recent(conn, symbol.upper(), interval, max(1, min(int(limit), KEEP)))


def _range_rows(symbol: str, interval: str, start_ms: int, end_ms: int) -> list[sqlite3.Row]:
    with _LOCK, closing(_connect()) as conn:
        return conn.execute(
            """
            select * from bars
            where symbol = ? and interval = ? and open_time between ? and ?
            order by open_time
            """,
            (symbol.upper(), interval, int(start_ms), int(end_ms)),
        ).fetchall()


def read_range(symbol: str, interval: str, start_ms: int, end_ms: int) -> list[DailyBar]:
    return [_bar_from_row(row) for row in _range_rows(symbol, interval, start_ms, end_ms)]


def _write_bars(
    conn: sqlite3.Connection,
    symbol: str,
    interval: str,
    rows: list[tuple[DailyBar, int, bool]],
) -> None:
    # A delayed REST snapshot can overlap a streaming update. Final stream
    # candles take precedence over snapshots of an in-progress candle.
    conn.executemany(
        """
        insert into bars (
          symbol, interval, open_time, open, high, low, close, volume,
          close_time, quote_volume, trades, observed_at, final
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        on conflict(symbol, interval, open_time) do update set
          open = excluded.open,
          high = excluded.high,
          low = excluded.low,
          close = excluded.close,
          volume = excluded.volume,
          close_time = excluded.close_time,
          quote_volume = excluded.quote_volume,
          trades = excluded.trades,
          observed_at = excluded.observed_at,
          final = excluded.final
        where (excluded.final > bars.final)
           or (excluded.final = bars.final and excluded.observed_at >= bars.observed_at)
        """,
        [
            (
                symbol,
                interval,
                bar.open_time_ms,
                str(bar.open),
                str(bar.high),
                str(bar.low),
                str(bar.close),
                str(bar.volume),
                bar.close_time_ms,
                str(bar.quote_volume),
                bar.trades,
                observed_at,
                final,
            )
            for bar, observed_at, final in rows
        ],
    )


def _prune(conn: sqlite3.Connection, symbol: str, interval: str) -> None:
    conn.execute(
        """
        delete from bars where symbol = ? and interval = ? and open_time < (
          select open_time from bars where symbol = ? and interval = ?
          order by open_time desc limit 1 offset ?
        )
        """,
        (symbol, interval, symbol, interval, STORE_CAP - 1),
    )


def save_bars(
    symbol: str,
    interval: str,
    bars: list[DailyBar],
    *,
    observed_at: int | None = None,
    rest_limit: int | None = None,
) -> None:
    if not bars:
        return
    symbol = symbol.upper()
    observed_at = observed_at if observed_at is not None else _now_ms()
    with _LOCK, closing(_connect()) as conn, conn:
        _write_bars(conn, symbol, interval, [(bar, observed_at, False) for bar in bars])
        _prune(conn, symbol, interval)
        if rest_limit is not None:
            conn.execute(
                """
                insert into seen (symbol, interval, seen_at, fetched_at, rest_at, rest_limit)
                values (?, ?, ?, ?, ?, ?)
                on conflict(symbol, interval) do update set
                  fetched_at = max(fetched_at, excluded.fetched_at),
                  rest_at = max(rest_at, excluded.rest_at),
                  rest_limit = max(rest_limit, excluded.rest_limit)
                """,
                (symbol, interval, time.time(), observed_at / 1000, observed_at, rest_limit),
            )


def save_stream_bars(rows: list[binance_ws.StreamBar], connection_at: int) -> None:
    grouped = defaultdict(list)
    for item in rows:
        if item.interval in DISPLAY_INTERVALS:
            grouped[(item.symbol, item.interval)].append(item)
    with _LOCK, closing(_connect()) as conn, conn:
        for (symbol, interval), items in grouped.items():
            _write_bars(conn, symbol, interval, [(item.bar, item.received_at, item.closed) for item in items])
            if any(item.closed for item in items):
                _prune(conn, symbol, interval)
            event_at = max(item.event_at for item in items)
            received_at = max(item.received_at for item in items)
            conn.execute(
                """
                insert into seen (symbol, interval, seen_at, ws_at, ws_received_at, repair_at)
                values (?, ?, 0, ?, ?, ?)
                on conflict(symbol, interval) do update set
                  ws_at = max(ws_at, excluded.ws_at),
                  ws_received_at = max(ws_received_at, excluded.ws_received_at),
                  repair_from = case
                    when excluded.repair_at > repair_at or excluded.ws_received_at - ws_received_at > ?
                    then case when rest_at >= repair_at or repair_from = 0
                              then max(rest_at, ws_received_at) else repair_from end
                    else repair_from end,
                  repair_at = max(repair_at, excluded.repair_at,
                    case when excluded.ws_received_at - ws_received_at > ?
                         then excluded.ws_received_at else 0 end)
                """,
                (symbol, interval, event_at, received_at, connection_at,
                 binance_ws.MAX_EVENT_AGE_MS, binance_ws.MAX_EVENT_AGE_MS),
            )


def _state(conn: sqlite3.Connection, symbol: str, interval: str) -> dict[str, int]:
    row = conn.execute(
        """
        select fetched_at, rest_at, rest_limit, ws_at, ws_received_at, repair_at, repair_from
        from seen where symbol = ? and interval = ?
        """,
        (symbol, interval),
    ).fetchone()
    return dict(row) if row else {}


def _stream_fresh(state: dict[str, int], now: int) -> bool:
    started = binance_ws.connection_started_at()
    return bool(started and state.get("ws_received_at", 0) >= started
                and -5000 <= now - state.get("ws_at", 0) <= binance_ws.MAX_EVENT_AGE_MS)


def status(symbol: str, interval: str) -> dict:
    symbol, interval = symbol.upper(), normalize_interval(interval)
    with _LOCK, closing(_connect()) as conn:
        state = _state(conn, symbol, interval)
        latest = conn.execute(
            """
            select open_time, close_time from bars where symbol = ? and interval = ?
            order by open_time desc limit 1
            """,
            (symbol, interval),
        ).fetchone()
    now = _now_ms()
    if not latest:
        return {"state": "offline", "source": None, "updated_at": None}

    ws_at = state.get("ws_at", 0)
    rest_at = state.get("rest_at", 0)
    repaired = rest_at >= state.get("repair_at", 0)
    current = latest["open_time"] <= now <= latest["close_time"]
    if current and repaired and _stream_fresh(state, now):
        return {"state": "live", "source": "websocket", "updated_at": ws_at}
    if current and repaired and 0 <= now - rest_at < REST_REFRESH_SEC * 1000:
        return {"state": "delayed", "source": "rest", "updated_at": rest_at}
    updated_at = max(ws_at, rest_at, int(state.get("fetched_at", 0) * 1000), latest["open_time"])
    return {
        "state": "delayed" if binance_ws.connected() else "reconnecting",
        "source": "cache",
        "updated_at": min(updated_at, now),
    }


def _first_gap(bars: list[DailyBar], step: int) -> int | None:
    return next(
        (left.open_time_ms for left, right in zip(bars, bars[1:])
         if right.open_time_ms - left.open_time_ms > step),
        None,
    )


def _claim_refresh(key: tuple[str, str]) -> bool:
    with _REFRESH_LOCK:
        if key in _refreshing or _failures.get(key, (0, 0))[0] > time.monotonic():
            return False
        _refreshing.add(key)
        return True


def _finish_refresh(key: tuple[str, str], succeeded: bool) -> None:
    with _REFRESH_LOCK:
        _refreshing.remove(key)
        if succeeded:
            _failures.pop(key, None)
            return
        now = time.monotonic()
        _, count = _failures.get(key, (0, 0))
        _failures[key] = (now + min(120, 10 * 2 ** count), min(count + 1, 4))
        for expired in [pair for pair, (until, _) in _failures.items() if now - until > HOT_SEC]:
            _failures.pop(expired, None)


def ensure_recent(client, symbol: str, interval: str, limit: int, force: bool = False) -> list[DailyBar]:
    symbol, interval = symbol.upper(), normalize_interval(interval)
    limit = max(1, min(int(limit), KEEP))
    note(symbol, interval)
    with _LOCK, closing(_connect()) as conn:
        cached = _recent(conn, symbol, interval, limit)
        state = _state(conn, symbol, interval)

    now = _now_ms()
    step = interval_to_ms(interval)
    gap = _first_gap(cached, step)
    need_history = not cached or state.get("rest_limit", 0) < limit
    rest_at = state.get("rest_at", 0)
    need_repair = rest_at < state.get("repair_at", 0)
    current = bool(cached and cached[-1].open_time_ms <= now <= cached[-1].close_time_ms)
    recent_rest = 0 <= now - rest_at < REST_REFRESH_SEC * 1000
    healthy_stream = current and gap is None and _stream_fresh(state, now)
    if not force and not need_history and not need_repair and (recent_rest or healthy_stream):
        return cached

    key = (symbol, interval)
    if not _claim_refresh(key):
        if cached:
            return cached
        raise FuturesKlineError("行情暂时不可用，正在等待重试")

    succeeded = False
    try:
        previous_limit = state.get("rest_limit", 0)
        repair_limit = max(limit, previous_limit)
        # Incremental callers can request just the newest five candles even
        # when the missing data is earlier in the original chart window.
        if need_repair and repair_limit > limit:
            gap = _first_gap(read_recent(symbol, interval, repair_limit), step)

        requested = limit if need_history else min(5, repair_limit)
        if cached:
            repair_from = cached[-1].open_time_ms
            if gap is not None:
                repair_from = min(repair_from, gap)
            if need_repair and state.get("repair_from"):
                repair_from = min(repair_from, state["repair_from"])
            requested = max(requested, min(repair_limit, (now - repair_from) // step + 2))
        fetched = client.fetch_klines(symbol, interval, limit=requested)
        if not fetched:
            raise FuturesKlineError(f"{symbol} {interval} 没有返回 K 线")
        save_bars(symbol, interval, fetched, observed_at=now, rest_limit=limit if need_history else 0)
        succeeded = True
    except (FuturesKlineError, OSError, ValueError) as exc:
        _LOG.warning("Binance REST refresh failed for %s %s: %s", symbol, interval, exc)
        if cached:
            return cached
        raise
    finally:
        _finish_refresh(key, succeeded)
    return read_recent(symbol, interval, limit)


def _watch_symbols() -> list[str]:
    path = accounts.data_dir() / "accounts.sqlite3"
    if not path.exists():
        return []
    found = {}
    try:
        with closing(sqlite3.connect(path)) as conn:
            for (raw,) in conn.execute("select symbols from watchlists"):
                text = str(raw or "")
                for part in text.replace("[", " ").replace("]", " ").replace('"', " ").split(","):
                    code = part.strip().upper()
                    if code.endswith("USDT") and code.isalnum():
                        found[code] = None
    except sqlite3.Error:
        return []
    return list(found)


def hot_pairs(limit: int = 80) -> list[tuple[str, str]]:
    global _watch_loaded_at, _watch_codes
    now = time.time()
    if now - _watch_loaded_at > 30:
        _watch_codes = _watch_symbols()
        _watch_loaded_at = now
    with _LOCK, closing(_connect()) as conn:
        active = conn.execute(
            "select symbol, interval from seen where seen_at >= ? order by seen_at desc limit ?",
            (now - HOT_SEC, limit),
        ).fetchall()
    pairs = dict.fromkeys(
        [("BTCUSDT", "15m"), *(tuple(row) for row in active if row["interval"] in DISPLAY_INTERVALS)]
    )
    pairs.update(dict.fromkeys((code, "15m") for code in _watch_codes))
    return list(pairs)[:limit]


def profile_for(client, symbol: str, interval: str, display: list[DailyBar]) -> tuple[str, list[DailyBar]]:
    if not display:
        return interval, []
    now = _now_ms()
    start = display[0].open_time_ms
    end = min(now, display[-1].close_time_ms)
    profile = choose_profile_interval(DISPLAY_INTERVALS, interval, start, end)
    if profile == interval:
        return profile, list(display)

    step = interval_to_ms(profile)
    rows = _range_rows(symbol, profile, start, end)
    have = [_bar_from_row(row) for row in rows]
    if have and have[0].open_time_ms <= start + step:
        gap = _first_gap(have, step)
        live_window = end == now
        if gap is not None:
            fetch_start = gap + step
        else:
            if have[-1].close_time_ms >= end and (
                not live_window or now - rows[-1]["observed_at"] < _PROFILE_REFRESH_MS
            ):
                return profile, have
            fetch_start = have[-1].open_time_ms
    else:
        fetch_start = start
    fine = client.fetch_klines_range(symbol, profile, fetch_start, end)
    if not fine:
        return interval, list(display)
    save_bars(symbol, profile, fine, observed_at=now)
    return profile, read_range(symbol, profile, start, end)


def start(client) -> None:
    global _started
    with _LOCK:
        if _started:
            return
        _started = True
    init()
    binance_ws.start(sys.modules[__name__])

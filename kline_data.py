from __future__ import annotations

import csv
from datetime import datetime, timezone
from decimal import Decimal
from pathlib import Path
from typing import Any, Iterable, List, NamedTuple, Optional, Sequence

from account_display import parse_amount


class DailyBar(NamedTuple):
    open_time_ms: int
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal
    volume: Decimal
    close_time_ms: int
    quote_volume: Decimal
    trades: int

    @property
    def open_date_utc(self) -> str:
        return datetime.fromtimestamp(self.open_time_ms / 1000, tz=timezone.utc).strftime(
            "%Y-%m-%d"
        )


CSV_FIELDS = [
    "open_date_utc",
    "open_time_ms",
    "open",
    "high",
    "low",
    "close",
    "volume",
    "quote_volume",
    "trades",
    "close_time_ms",
]


def unwrap_klines_payload(payload: Any) -> List[Any]:
    """Normalize SDK / raw Binance kline payloads into a list of rows."""
    if payload is None:
        return []
    actual = getattr(payload, "actual_instance", None)
    if actual is not None:
        return unwrap_klines_payload(actual)
    if isinstance(payload, dict) and "data" in payload:
        return unwrap_klines_payload(payload["data"])
    if isinstance(payload, list):
        return payload
    return []


def _row_values(row: Any) -> Optional[Sequence[Any]]:
    if isinstance(row, (list, tuple)) and len(row) >= 9:
        return row
    if isinstance(row, dict):
        keys = (
            "open_time",
            "open",
            "high",
            "low",
            "close",
            "volume",
            "close_time",
            "quote_volume",
            "trades",
        )
        if all(k in row for k in keys):
            return [row[k] for k in keys]
    return None


def parse_klines(payload: Any) -> List[DailyBar]:
    bars: List[DailyBar] = []
    for row in unwrap_klines_payload(payload):
        values = _row_values(row)
        if values is None:
            continue
        try:
            bars.append(
                DailyBar(
                    open_time_ms=int(values[0]),
                    open=parse_amount(values[1]),
                    high=parse_amount(values[2]),
                    low=parse_amount(values[3]),
                    close=parse_amount(values[4]),
                    volume=parse_amount(values[5]),
                    close_time_ms=int(values[6]),
                    quote_volume=parse_amount(values[7]),
                    trades=int(values[8]),
                )
            )
        except (TypeError, ValueError, IndexError):
            continue
    bars.sort(key=lambda bar: bar.open_time_ms)
    return bars


def save_klines_csv(bars: Iterable[DailyBar], path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=CSV_FIELDS)
        writer.writeheader()
        for bar in bars:
            writer.writerow(
                {
                    "open_date_utc": bar.open_date_utc,
                    "open_time_ms": bar.open_time_ms,
                    "open": str(bar.open),
                    "high": str(bar.high),
                    "low": str(bar.low),
                    "close": str(bar.close),
                    "volume": str(bar.volume),
                    "quote_volume": str(bar.quote_volume),
                    "trades": bar.trades,
                    "close_time_ms": bar.close_time_ms,
                }
            )
    return path

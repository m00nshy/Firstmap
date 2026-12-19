"""JSON payload for the GPU/canvas kline desktop app."""

from __future__ import annotations

from typing import Any, Mapping, Sequence

from futures_klines import interval_label
from kline_data import DailyBar


def bar_candle(bar: DailyBar) -> dict[str, float | int]:
    return {
        "t": int(bar.open_time_ms),
        "ct": int(bar.close_time_ms),
        "o": float(bar.open),
        "h": float(bar.high),
        "l": float(bar.low),
        "c": float(bar.close),
        "v": float(bar.volume),
    }


def fine_arrays(bars: Sequence[DailyBar]) -> dict[str, list]:
    return {
        "t": [int(bar.open_time_ms) for bar in bars],
        "o": [float(bar.open) for bar in bars],
        "h": [float(bar.high) for bar in bars],
        "l": [float(bar.low) for bar in bars],
        "c": [float(bar.close) for bar in bars],
        "v": [float(bar.volume) for bar in bars],
    }


def chart_payload(raw: Mapping[str, Any]) -> dict[str, Any]:
    display = list(raw.get("display_bars") or [])
    fine_bars = raw.get("fine_bars")
    fine = list(display if fine_bars is None else fine_bars)
    intervals = [str(item) for item in (raw.get("intervals") or [])]
    tick_size = raw.get("tick_size")
    return {
        "symbol": str(raw.get("symbol") or ""),
        "interval": str(raw.get("interval") or ""),
        "interval_label": interval_label(str(raw.get("interval") or "1m")),
        "intervals": [
            {"code": code, "label": f"{interval_label(code)} ({code})"}
            for code in intervals
        ],
        "symbols": [str(name).upper() for name in (raw.get("symbols") or [])],
        "tick_size": float(tick_size) if tick_size is not None else None,
        "profile_interval": str(raw.get("profile_interval") or ""),
        "bars": [bar_candle(bar) for bar in display],
        "fine": fine_arrays(fine),
        "exhausted": bool(raw.get("exhausted", False)),
    }

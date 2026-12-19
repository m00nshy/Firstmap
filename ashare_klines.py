"""A-share klines. Each symbol and interval is requested at most once a minute."""

from __future__ import annotations

import re
import threading
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

import requests

from kline_data import DailyBar

SH = timezone(timedelta(hours=8))
SINA_URL = (
    "https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/"
    "CN_MarketData.getKLineData"
)
SUGGEST_URL = "https://searchadapter.eastmoney.com/api/suggest/get"
TIMEOUT = 20
KLINE_LIMIT = 1500
QUOTE_TTL_SEC = 60
DEFAULT_SYMBOL = "600519"

INTERVALS = ("1m", "5m", "15m", "30m", "1h", "1d", "1w", "1M")
SINA_SCALE = {
    "1m": 1,
    "5m": 5,
    "15m": 15,
    "30m": 30,
    "1h": 60,
    "1d": 240,
}
LABELS = {
    "1m": "1分钟",
    "5m": "5分钟",
    "15m": "15分钟",
    "30m": "30分钟",
    "1h": "60分钟",
    "1d": "日线",
    "1w": "周线",
    "1M": "月线",
}
WATCHLIST = (
    ("600519", "贵州茅台"),
    ("000001", "平安银行"),
    ("300750", "宁德时代"),
    ("601318", "中国平安"),
    ("000858", "五粮液"),
    ("600036", "招商银行"),
)

UNIT_MS = {
    "s": 1_000,
    "m": 60_000,
    "h": 3_600_000,
    "d": 86_400_000,
    "w": 7 * 86_400_000,
    "M": 30 * 86_400_000,
}


class AshareKlineError(RuntimeError):
    pass


def interval_to_ms(interval: str) -> int:
    if not interval or interval[-1] not in UNIT_MS:
        raise ValueError(f"无法解析周期: {interval}")
    return int(interval[:-1]) * UNIT_MS[interval[-1]]


def interval_label(interval: str) -> str:
    return LABELS.get(interval, interval)


def sina_symbol(code: str) -> str:
    if code.startswith(("4", "8")) or code.startswith("92"):
        return f"bj{code}"
    if code.startswith(("5", "6")) or (code.startswith("9") and not code.startswith("92")):
        return f"sh{code}"
    return f"sz{code}"


def _as_decimal(value: Any) -> Decimal:
    text = str(value if value not in (None, "") else "0").replace(",", "")
    try:
        return Decimal(text)
    except Exception as exc:  # noqa: BLE001
        raise AshareKlineError(f"行情数字无法解析: {value}") from exc


def _parse_bar_time(text: str) -> int:
    raw = text.strip()
    if len(raw) <= 10:
        moment = datetime.strptime(raw[:10], "%Y-%m-%d")
    else:
        moment = datetime.strptime(raw[:19], "%Y-%m-%d %H:%M:%S")
    return int(moment.replace(tzinfo=SH).timestamp() * 1000)


def _rows_to_bars(rows: List[dict], interval: str) -> List[DailyBar]:
    step = interval_to_ms("1d" if interval in {"1w", "1M"} else interval)
    bars: List[DailyBar] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        open_ms = _parse_bar_time(str(row.get("day") or ""))
        bars.append(
            DailyBar(
                open_time_ms=open_ms,
                open=_as_decimal(row.get("open")),
                high=_as_decimal(row.get("high")),
                low=_as_decimal(row.get("low")),
                close=_as_decimal(row.get("close")),
                volume=_as_decimal(row.get("volume")),
                close_time_ms=open_ms + step - 1,
                quote_volume=Decimal("0"),
                trades=0,
            )
        )
    bars.sort(key=lambda bar: bar.open_time_ms)
    return bars


def _aggregate(bars: List[DailyBar], interval: str) -> List[DailyBar]:
    grouped: List[List[DailyBar]] = []
    current_key: Any = None
    bucket: List[DailyBar] = []
    for bar in bars:
        moment = datetime.fromtimestamp(bar.open_time_ms / 1000, tz=SH)
        if interval == "1M":
            key: Any = (moment.year, moment.month)
        else:
            key = moment.date() - timedelta(days=moment.weekday())
        if current_key is None or key == current_key:
            bucket.append(bar)
            current_key = key
            continue
        if bucket:
            grouped.append(bucket)
        bucket = [bar]
        current_key = key
    if bucket:
        grouped.append(bucket)
    out: List[DailyBar] = []
    for group in grouped:
        first, last = group[0], group[-1]
        out.append(
            DailyBar(
                open_time_ms=first.open_time_ms,
                open=first.open,
                high=max(item.high for item in group),
                low=min(item.low for item in group),
                close=last.close,
                volume=sum((item.volume for item in group), Decimal("0")),
                close_time_ms=last.close_time_ms,
                quote_volume=Decimal("0"),
                trades=0,
            )
        )
    return out


class AshareKlineClient:
    def __init__(self, session: Optional[requests.Session] = None) -> None:
        self.session = session or requests.Session()
        self.session.headers.setdefault(
            "User-Agent",
            (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/122.0.0.0 Safari/537.36"
            ),
        )
        self._lock = threading.Lock()
        self._cache: Dict[Tuple[Any, ...], Tuple[float, Any]] = {}

    def _fresh(self, key: Tuple[Any, ...]) -> Any:
        item = self._cache.get(key)
        if item is None:
            return None
        stored_at, value = item
        if time.monotonic() - stored_at >= QUOTE_TTL_SEC:
            return None
        return value

    def _store(self, key: Tuple[Any, ...], value: Any) -> None:
        self._cache[key] = (time.monotonic(), value)

    def _get_json(self, url: str, params: Dict[str, Any], referer: str) -> Any:
        last_error: Optional[Exception] = None
        for attempt in range(2):
            try:
                response = self.session.get(
                    url,
                    params=params,
                    headers={"Referer": referer},
                    timeout=TIMEOUT,
                )
                if response.status_code >= 400:
                    raise AshareKlineError(f"行情接口失败 ({response.status_code})")
                return response.json()
            except AshareKlineError:
                raise
            except (requests.RequestException, ValueError) as exc:
                last_error = exc
                if attempt == 0:
                    time.sleep(1)
        raise AshareKlineError("行情暂时拉不到，等一分钟再试") from last_error

    def resolve(self, raw: str) -> str:
        text = str(raw or "").strip()
        digits = re.findall(r"\d{6}", text)
        if digits:
            return digits[0]
        if not text:
            return DEFAULT_SYMBOL
        key = ("name", text.casefold())
        with self._lock:
            cached = self._fresh(key)
        if isinstance(cached, str):
            return cached
        payload = self._get_json(
            SUGGEST_URL,
            {"input": text, "type": "14", "count": "8"},
            "https://quote.eastmoney.com/",
        )
        table = payload.get("QuotationCodeTable") if isinstance(payload, dict) else None
        rows = table.get("Data") if isinstance(table, dict) else None
        code = ""
        name = ""
        if isinstance(rows, list):
            exact_code = ""
            exact_name = ""
            first_code = ""
            first_name = ""
            for item in rows:
                if not isinstance(item, dict):
                    continue
                if str(item.get("Classify") or "") != "AStock":
                    continue
                found = str(item.get("Code") or "").strip()
                if not re.fullmatch(r"\d{6}", found):
                    continue
                found_name = str(item.get("Name") or "").strip()
                if not first_code:
                    first_code, first_name = found, found_name
                if found_name == text:
                    exact_code, exact_name = found, found_name
                    break
            code, name = (exact_code, exact_name) if exact_code else (first_code, first_name)
        if not code:
            raise AshareKlineError(f"没有找到股票：{text}")
        with self._lock:
            self._store(key, code)
            if name:
                self._store(("label", code), f"{code} {name}")
        return code

    def _label(self, code: str) -> str:
        with self._lock:
            cached = self._fresh(("label", code))
        if isinstance(cached, str):
            return cached
        for item_code, item_name in WATCHLIST:
            if item_code == code:
                return f"{item_code} {item_name}"
        return code

    def fetch_klines(
        self,
        symbol: str,
        interval: str,
        limit: int = KLINE_LIMIT,
        end: str = "20500101",
    ) -> List[DailyBar]:
        del end  # The quote endpoint returns the latest bars; older pages are not polled.
        if interval not in LABELS:
            raise AshareKlineError("不支持这个周期")
        code = self.resolve(symbol)
        size = max(1, min(int(limit), KLINE_LIMIT))
        key = ("kline", code, interval, size)
        with self._lock:
            cached = self._fresh(key)
            if isinstance(cached, list):
                return list(cached)
        if interval in {"1w", "1M"}:
            bars = _aggregate(self.fetch_klines(code, "1d", limit=size), interval)
        else:
            payload = self._get_json(
                SINA_URL,
                {
                    "symbol": sina_symbol(code),
                    "scale": SINA_SCALE[interval],
                    "ma": "no",
                    "datalen": size,
                },
                "https://finance.sina.com.cn/",
            )
            if not isinstance(payload, list):
                raise AshareKlineError(f"{code} 没有返回 K 线")
            bars = _rows_to_bars(payload, interval)
        with self._lock:
            self._store(key, bars)
        return list(bars)

    def _symbol_choices(self, code: str) -> List[str]:
        current = self._label(code)
        choices = [current]
        seen = {current, code}
        for item_code, item_name in WATCHLIST:
            text = f"{item_code} {item_name}"
            if text not in seen and item_code not in seen:
                choices.append(text)
                seen.add(text)
        return choices

    def load_chart(
        self,
        symbol: str = DEFAULT_SYMBOL,
        interval: str = "15m",
        limit: int = KLINE_LIMIT,
        profile: bool = True,
    ) -> Dict[str, Any]:
        del profile  # Displayed bars are the only quote request.
        code = self.resolve(symbol)
        if interval not in LABELS:
            interval = "15m"
        display = self.fetch_klines(code, interval, limit=limit)
        if not display:
            raise AshareKlineError(f"{code} {interval_label(interval)} 没有 K 线")
        return {
            "symbol": code,
            "interval": interval,
            "intervals": list(INTERVALS),
            "tick_size": Decimal("0.01"),
            "display_bars": display,
            "fine_bars": list(display),
            "profile_interval": interval,
            "symbols": self._symbol_choices(code),
        }

    def load_history(
        self,
        symbol: str,
        interval: str,
        before_ms: int,
        limit: int = KLINE_LIMIT,
    ) -> Dict[str, Any]:
        code = self.resolve(symbol)
        if interval not in LABELS:
            interval = "15m"
        display = [
            bar
            for bar in self.fetch_klines(code, interval, limit=limit)
            if bar.open_time_ms < int(before_ms)
        ]
        if not display:
            return {
                "symbol": code,
                "interval": interval,
                "display_bars": [],
                "fine_bars": [],
                "profile_interval": interval,
                "exhausted": True,
            }
        return {
            "symbol": code,
            "interval": interval,
            "display_bars": display,
            "fine_bars": list(display),
            "profile_interval": interval,
            "exhausted": True,
        }

    def fetch_klines_range(
        self,
        symbol: str,
        interval: str,
        start_ms: int,
        end_ms: int,
        max_bars: int = KLINE_LIMIT,
    ) -> List[DailyBar]:
        bars = self.fetch_klines(symbol, interval, limit=max_bars)
        return [
            bar
            for bar in bars
            if int(start_ms) <= bar.open_time_ms <= int(end_ms)
        ]

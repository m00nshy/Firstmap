"""FirstMap: U本位 K线 + 右侧成交量热力。"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Tuple
from urllib.parse import parse_qs, quote, urlparse

import accounts
import binance_ws
import market_store
import stripe_billing
from chart_payload import bar_candle, chart_payload, fine_arrays
from futures_klines import SYMBOL, FuturesKlineClient, FuturesKlineError, interval_to_ms, PREFERRED_USDT_SYMBOLS

HOST = "127.0.0.1"
PORT = 8788
DEFAULT_LIMIT = 1500
DEFAULT_INTERVAL = "15m"
HISTORY_LIMIT = 1500
MINUTE_MAX_SPAN_MS = 40 * 86_400_000
MINUTE_MAX_BARS = 1500
DRILL_INTERVALS = {
    "1m",
    "3m",
    "5m",
    "15m",
    "30m",
    "1h",
    "2h",
    "4h",
    "6h",
    "8h",
    "12h",
    "1d",
}
SYMBOL_ALIASES = {
    "CLUUSDT": "CLUSDT",
    "CLU": "CLUSDT",
    "CL": "CLUSDT",
}


def app_root() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)  # type: ignore[attr-defined]
    return Path(__file__).resolve().parent


WEB_DIR = app_root() / "kline_web"
LOG = logging.getLogger(__name__)
CLIENT = FuturesKlineClient()
SESSION_COOKIE = "firstmap_session"
LEGACY_COOKIE = "firstmap_auth"
LOGIN_WINDOW_SEC = 600
LOGIN_MAX_FAILS = 8
SESSION_MAX_AGE = 14 * 24 * 60 * 60
_login_fails: dict[str, tuple[int, float]] = {}
_login_lock = threading.Lock()
TICKER_PATH = "/fapi/v1/ticker/24hr"
TICKER_TTL = 12.0
_ticker_cache: dict[str, dict] = {}
_ticker_retry_at = 0.0
_ticker_lock = threading.Lock()
INDEX_SYMBOLS = ("BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT")
_CACHE_MAX = 64
_cache_lock = threading.Lock()
_result_cache: dict[tuple, tuple[float, dict]] = {}
_inflight: dict[tuple, "_Flight"] = {}
_pace_lock = threading.Lock()
_pace: dict[tuple, list[float]] = {}


class PaceError(Exception):
    """This account asked for too many fresh Binance reads."""


class _Flight:
    def __init__(self) -> None:
        self.event = threading.Event()
        self.value: dict | None = None
        self.error: BaseException | None = None


def _pace_ok(user_id: int, kind: str, limit: int, window: float) -> bool:
    now = time.monotonic()
    key = (int(user_id), kind)
    with _pace_lock:
        hits = [stamp for stamp in _pace.get(key, ()) if now - stamp < window]
        if len(hits) >= limit:
            _pace[key] = hits
            return False
        hits.append(now)
        _pace[key] = hits
        return True


def _trim_cache(now: float) -> None:
    expired = [key for key, (stamp, _value) in _result_cache.items() if now - stamp > 180]
    for key in expired:
        _result_cache.pop(key, None)
    if len(_result_cache) <= _CACHE_MAX:
        return
    oldest = sorted(_result_cache.items(), key=lambda item: item[1][0])
    for key, _item in oldest[: len(_result_cache) - _CACHE_MAX]:
        _result_cache.pop(key, None)


def _cached(key: tuple, ttl: float, loader, user_id: int, kind: str, limit: int, window: float) -> dict:
    """Share one Binance read across the same chart for a few seconds."""
    now = time.monotonic()
    with _cache_lock:
        hit = _result_cache.get(key)
        if hit and now - hit[0] < ttl:
            return hit[1]
        flight = _inflight.get(key)
        if flight is None:
            if not _pace_ok(user_id, kind, limit, window):
                raise PaceError()
            flight = _Flight()
            _inflight[key] = flight
            leader = True
        else:
            leader = False
    if not leader:
        flight.event.wait(25)
        if flight.error is not None:
            raise flight.error
        if flight.value is not None:
            return flight.value
        raise FuturesKlineError("行情暂时拉不到")
    try:
        value = loader()
    except BaseException as exc:
        flight.error = exc
        with _cache_lock:
            _inflight.pop(key, None)
        flight.event.set()
        raise
    flight.value = value
    with _cache_lock:
        _result_cache[key] = (time.monotonic(), value)
        _trim_cache(time.monotonic())
        _inflight.pop(key, None)
    flight.event.set()
    return value

def resolve_symbol(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        return SYMBOL
    if all(ord(c) < 128 for c in text):
        key = text.upper()
        mapped = SYMBOL_ALIASES.get(key) or SYMBOL_ALIASES.get(
            key.replace("USDT", "") + "USDT"
        )
        if mapped:
            return mapped
        return key if key.endswith("USDT") else f"{key}USDT"
    return text if text.endswith("USDT") else f"{text}USDT"


def _query_int(params: dict, key: str, default: int, lo: int, hi: int) -> int:
    raw = (params.get(key) or [str(default)])[0]
    try:
        return max(lo, min(hi, int(raw)))
    except (TypeError, ValueError):
        return default


def _load_chart(symbol: str, interval: str, limit: int, user_id: int, after: int | None = None) -> dict:
    interval = market_store.normalize_interval(interval)
    incremental = after is not None

    def run() -> dict:
        bars = market_store.ensure_recent(CLIENT, symbol, interval, limit)
        if not bars:
            raise FuturesKlineError(f"{symbol} {interval} 没有返回 K 线")
        if after and after < bars[0].open_time_ms:
            last = bars[-1].open_time_ms
            first = max(after, last - (DEFAULT_LIMIT - 1) * interval_to_ms(interval))
            bars = market_store.read_range(symbol, interval, first, last)
        elif after:
            bars = [bar for bar in bars if bar.open_time_ms >= after]
        payload = chart_payload({
            "symbol": symbol,
            "interval": interval,
            "intervals": () if incremental else market_store.DISPLAY_INTERVALS,
            "symbols": () if incremental else CLIENT.cached_usdt_symbols() or PREFERRED_USDT_SYMBOLS,
            "tick_size": CLIENT.cached_tick_size(symbol),
            "display_bars": bars,
            "fine_bars": [],
            "profile_interval": interval,
        })
        payload["market_data"] = market_store.status(symbol, interval)
        return payload

    kind = "chart_live" if incremental else "chart"
    return _cached((kind, symbol, interval, limit, after), 1.0, run, user_id, kind, 100 if incremental else 24, 60)


def _load_history(symbol: str, interval: str, before: int, user_id: int) -> dict:
    interval = market_store.normalize_interval(interval)

    def run() -> dict:
        bars = CLIENT.fetch_klines(symbol, interval, end_time=before - 1, limit=HISTORY_LIMIT)
        bars = [bar for bar in bars if bar.open_time_ms < before]
        return chart_payload({
            "symbol": symbol,
            "interval": interval,
            "display_bars": bars,
            "fine_bars": [],
            "exhausted": len(bars) < HISTORY_LIMIT,
        })

    return _cached(("history", symbol, interval, before), 180.0, run, user_id, "history", 30, 60)


def _load_profile(symbol: str, interval: str, start: int, end: int, user_id: int) -> dict:
    def run() -> dict:
        step = interval_to_ms(interval)
        now = int(time.time() * 1000)
        end_ms = min(end, now)
        if end_ms < start:
            return {"symbol": symbol, "interval": interval, "profile_interval": interval, "fine": fine_arrays([])}
        last_open = start + ((end_ms - start) // step) * step
        bars = market_store.read_range(symbol, interval, start, end_ms)
        expected = (last_open - start) // step + 1
        if len(bars) < expected:
            # History pages are independent of the ingestion cache.
            bars = CLIENT.fetch_klines_range(symbol, interval, start, end_ms, max_bars=HISTORY_LIMIT + 1)
        profile_interval, fine = market_store.profile_for(CLIENT, symbol, interval, bars)
        return {"symbol": symbol, "interval": interval, "profile_interval": profile_interval, "fine": fine_arrays(fine)}

    return _cached(("profile", symbol, interval, start, end), 8.0, run, user_id, "profile", 40, 60)


def _load_spark(symbol: str, user_id: int) -> dict:
    def run() -> dict:
        bars = market_store.ensure_recent(CLIENT, symbol, "1m", 240)
        closes = [float(bar.close) for bar in bars]
        return {"p": closes, "n": len(closes), "date": "", "market_data": market_store.status(symbol, "1m")}

    return _cached(("spark", symbol), TICKER_TTL, run, user_id, "spark", 480, 60)


def _load_minute(symbol: str, interval: str, start: int, end: int, user_id: int) -> dict:
    def run() -> dict:
        bars = CLIENT.fetch_klines_range(symbol, interval, start, end, max_bars=MINUTE_MAX_BARS)
        return {"symbol": symbol, "interval": interval, "bars": [bar_candle(bar) for bar in bars]}

    return _cached(("minute", symbol, interval, start, end), 20.0, run, user_id, "minute", 20, 60)


def _market() -> dict:
    return {"state": "open", "label": "U本位 · 24小时", "next_checkpoint_ms": 8000}


def _rest_quote(symbol: str, data: dict) -> dict:
    last = float(data["lastPrice"])
    open_ = float(data["openPrice"])
    high = float(data["highPrice"])
    low = float(data["lowPrice"])
    return {
        "code": symbol,
        "name": symbol[:-4] if symbol.endswith("USDT") else symbol,
        "price": last,
        "change": float(data["priceChange"]),
        "pct": float(data["priceChangePercent"]),
        "open": open_,
        "prev_close": open_,
        "high": high,
        "low": low,
        "volume": float(data["volume"]),
        "amount": float(data["quoteVolume"]),
        "amplitude": ((high - low) / open_ * 100) if open_ else None,
        "time": "",
        "updated_at": int(data.get("closeTime") or time.time() * 1000),
        "source": "rest",
        "state": "delayed",
    }


def _refresh_tickers() -> None:
    global _ticker_cache, _ticker_retry_at
    if time.monotonic() < _ticker_retry_at or not _ticker_lock.acquire(blocking=False):
        return
    try:
        if time.monotonic() < _ticker_retry_at:
            return
        _ticker_retry_at = time.monotonic() + TICKER_TTL
        try:
            rows = CLIENT.get_json(TICKER_PATH)
            if not isinstance(rows, list):
                raise FuturesKlineError("币安未返回报价列表")
            quotes = {}
            for row in rows:
                if not isinstance(row, dict):
                    continue
                symbol = str(row.get("symbol") or "").upper()
                if symbol.endswith("USDT"):
                    try:
                        quotes[symbol] = _rest_quote(symbol, row)
                    except (TypeError, ValueError, KeyError):
                        continue
            if quotes:
                _ticker_cache = quotes
        except (FuturesKlineError, OSError, ValueError) as exc:
            LOG.warning("Binance REST tickers unavailable: %s", exc)
    finally:
        _ticker_lock.release()


def _quotes(symbols: list[str] | tuple[str, ...]) -> list[dict]:
    binance_ws.note_quotes(symbols)
    live = {symbol: binance_ws.latest_quote(symbol) for symbol in symbols}
    if any(quote is None for quote in live.values()):
        _refresh_tickers()
    result = []
    now = int(time.time() * 1000)
    for symbol in symbols:
        quote = live[symbol]
        if quote is None:
            rest = _ticker_cache.get(symbol)
            if rest and now - rest["updated_at"] < (TICKER_TTL + 10) * 1000:
                quote = rest
            else:
                candidates = [value for value in (rest, binance_ws.latest_quote(symbol, max_age=None)) if value]
                if candidates:
                    last = max(candidates, key=lambda value: value["updated_at"])
                    quote = {**last, "source": "cache", "state": "delayed"}
        if quote is not None:
            result.append(quote)
    return result


def _search_symbols(query: str, limit: int) -> list:
    text = query.strip().upper().replace(" ", "")
    if text and not text.endswith("USDT") and text.isalnum():
        text_usdt = f"{text}USDT"
    else:
        text_usdt = text
    try:
        names = CLIENT.list_usdt_symbols()
    except (FuturesKlineError, OSError, ValueError) as exc:
        LOG.warning("Binance contract directory unavailable: %s", exc)
        names = CLIENT.cached_usdt_symbols() or list(PREFERRED_USDT_SYMBOLS)
    if not text:
        preferred = [name for name in PREFERRED_USDT_SYMBOLS if name in names]
        picks = preferred or names[:limit]
    else:
        picks = [name for name in names if text in name or text_usdt == name]
        picks.sort(key=lambda name: (name != text_usdt, not name.startswith(text), name))
    items = []
    for name in picks[:limit]:
        items.append({
            "code": name,
            "name": name[:-4] if name.endswith("USDT") else name,
            "py": "",
            "exchange": "USDT",
        })
    return items


class Handler(BaseHTTPRequestHandler):
    server_version = "FirstMap/1.0"

    def log_message(self, fmt: str, *args) -> None:
        return

    def _send(self, code: int, body: bytes, content_type: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, payload: dict, code: int = 200, cookies: list[str] | None = None) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for cookie in cookies or []:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(body)

    def _client_ip(self) -> str:
        forwarded = self.headers.get("X-Forwarded-For") or ""
        if forwarded:
            return forwarded.split(",")[0].strip()
        return self.client_address[0]

    def _cookie(self, name: str) -> str:
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            key, _, value = part.strip().partition("=")
            if key == name:
                return value
        return ""

    def _https(self) -> bool:
        proto = (self.headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
        return proto == "https"

    def _session_cookie(self, token: str) -> str:
        secure = "; Secure" if self._https() else ""
        return (
            f"{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; "
            f"Max-Age={SESSION_MAX_AGE}{secure}"
        )

    def _clear_cookie(self, name: str) -> str:
        return f"{name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"

    def _viewer(self) -> dict | None:
        if not hasattr(self, "_viewer_row"):
            self._viewer_row = accounts.user_from_token(self._cookie(SESSION_COOKIE))
        return self._viewer_row

    def _read_body(self, limit: int = 8192) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        raw = self.rfile.read(max(0, min(length, limit)))
        if not raw:
            return {}
        text = raw.decode("utf-8", "replace")
        ctype = self.headers.get("Content-Type") or ""
        if "application/json" in ctype:
            data = json.loads(text)
            return data if isinstance(data, dict) else {}
        return {key: values[0] for key, values in parse_qs(text).items() if values}

    def _with_access(self, data: dict) -> dict:
        user = self._viewer()
        out = dict(data)
        member = accounts.is_member(user)
        out["member"] = member
        out["admin"] = bool(user and user.get("admin"))
        out["email"] = user["email"] if user else ""
        return out

    def _login_limited(self) -> bool:
        now = time.monotonic()
        with _login_lock:
            count, started = _login_fails.get(self._client_ip(), (0, now))
            if now - started > LOGIN_WINDOW_SEC:
                return False
            return count >= LOGIN_MAX_FAILS

    def _note_login_fail(self) -> None:
        now = time.monotonic()
        ip = self._client_ip()
        with _login_lock:
            count, started = _login_fails.get(ip, (0, now))
            if now - started > LOGIN_WINDOW_SEC:
                count, started = 0, now
            _login_fails[ip] = (count + 1, started)

    def _clear_login_fail(self) -> None:
        with _login_lock:
            _login_fails.pop(self._client_ip(), None)

    def _send_login(self) -> None:
        page = (WEB_DIR / "login.html").read_bytes()
        self._send(200, page, "text/html; charset=utf-8")

    def _send_home(self) -> None:
        self._send(200, (WEB_DIR / "home.html").read_bytes(), "text/html; charset=utf-8")

    def _redirect(self, location: str) -> None:
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def _reject(self) -> None:
        if self.path.startswith("/api/"):
            self._json({"error": "请先登录", "code": "auth"}, 401)
            return
        self._send_login()

    def _public_base(self) -> str:
        env = os.environ.get("FIRSTMAP_PUBLIC_BASE", "").strip().rstrip("/")
        if env:
            return env
        host = (self.headers.get("Host") or f"{HOST}:{PORT}").split(",")[0].strip()
        hostname = host.split("%")[0].split(":")[0].lower()
        if hostname in {"127.0.0.1", "localhost"}:
            proto = "https" if self._https() else "http"
        else:
            proto = "https"
        return f"{proto}://{host}"

    def _google_user(self, credential: str) -> dict:
        client_id = accounts.google_client_id()
        if not client_id:
            raise ValueError("google_off")
        if not credential or len(credential) > 8000:
            raise ValueError("bad_google")
        url = "https://oauth2.googleapis.com/tokeninfo?id_token=" + quote(credential, safe="")
        try:
            with urllib.request.urlopen(url, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except (OSError, urllib.error.URLError, json.JSONDecodeError, UnicodeError, ValueError):
            raise ValueError("bad_google") from None
        if not isinstance(data, dict):
            raise ValueError("bad_google")
        if data.get("aud") != client_id:
            raise ValueError("bad_google")
        if data.get("iss") not in {"accounts.google.com", "https://accounts.google.com"}:
            raise ValueError("bad_google")
        if str(data.get("email_verified")).lower() != "true":
            raise ValueError("bad_google")
        return accounts.login_google(str(data.get("email") or ""))

    def _open_session(self, user: dict) -> None:
        token = accounts.create_session(user["id"])
        self._clear_login_fail()
        self._json(
            {"ok": True},
            cookies=[self._session_cookie(token), self._clear_cookie(LEGACY_COOKIE)],
        )

    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        if path == "/api/logout":
            accounts.drop_session(self._cookie(SESSION_COOKIE))
            self.send_response(303)
            self.send_header("Location", "/")
            self.send_header("Set-Cookie", self._clear_cookie(SESSION_COOKIE))
            self.send_header("Set-Cookie", self._clear_cookie(LEGACY_COOKIE))
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path in {"/api/login", "/api/register", "/api/register/code", "/api/forgot", "/api/reset", "/api/login/google"}:
            self._post_public(path)
            return
        if path == "/api/stripe/webhook":
            self._post_stripe_webhook()
            return
        viewer = self._viewer()
        if path in {"/api/billing/checkout", "/api/billing/portal"}:
            self._post_billing(path, viewer)
            return
        if path == "/api/watchlist":
            self._post_watchlist(viewer)
            return
        if path == "/api/password":
            self._post_own_password(viewer)
            return
        if path == "/api/sessions/others":
            if not viewer:
                self._json({"error": "请先登录", "code": "auth"}, 401)
                return
            dropped = accounts.drop_other_sessions(viewer["id"], self._cookie(SESSION_COOKIE))
            self._json({"ok": True, "dropped": dropped})
            return
        if path == "/api/admin/member":
            self._post_member(viewer)
            return
        if path == "/api/admin/password":
            self._post_admin_password(viewer)
            return
        if path == "/api/admin/delete":
            self._post_admin_delete(viewer)
            return
        self._json({"error": "not found"}, 404)

    def _post_public(self, path: str) -> None:
        if path in {"/api/login", "/api/register", "/api/register/code", "/api/forgot", "/api/login/google"} and self._login_limited():
            self._json({"error": "试得太频繁，等十分钟再试", "code": "rate"}, 429)
            return
        try:
            body = self._read_body()
        except (json.JSONDecodeError, ValueError, UnicodeError):
            self._json({"error": "请求无效", "code": "missing"}, 400)
            return
        email = str(body.get("email") or "")
        password = body.get("password") if isinstance(body.get("password"), str) else ""
        confirm = body.get("confirm") if isinstance(body.get("confirm"), str) else ""
        try:
            if path == "/api/register/code":
                if not accounts.smtp_ready():
                    self._json({"error": "发信还没配置，暂时无法发送验证码", "code": "mail_off"}, 503)
                    return
                plain = accounts.prepare_register_code(email)
                if not accounts.try_send_code(accounts.normalize_email(email), plain):
                    accounts.revoke_register_code(email)
                    self._json({"error": "验证码发送失败，请稍后再试", "code": "mail_fail"}, 502)
                    return
                self._json({"ok": True})
                return
            if path == "/api/register":
                if password != confirm:
                    raise ValueError("mismatch")
                user = accounts.register(email, password, str(body.get("code") or ""))
                self._open_session(user)
                return
            if path == "/api/login":
                user = accounts.authenticate(email, password)
                if not user:
                    self._note_login_fail()
                    self._json({"error": "邮箱或密码不对", "code": "bad_login"}, 401)
                    return
                self._open_session(user)
                return
            if path == "/api/login/google":
                user = self._google_user(str(body.get("credential") or ""))
                self._open_session(user)
                return
            if path == "/api/forgot":
                self._note_login_fail()
                token = accounts.start_reset(email)
                if token:
                    link = f"{self._public_base()}/reset?token={token}"
                    accounts.try_send_reset(accounts.normalize_email(email), link)
                self._json({"ok": True})
                return
            if password != confirm:
                raise ValueError("mismatch")
            if not accounts.apply_reset(str(body.get("token") or ""), password):
                self._json({"error": "链接无效或已过期", "code": "bad_reset"}, 400)
                return
            self._json({"ok": True})
        except ValueError as exc:
            code = str(exc)
            messages = {
                "bad_email": "邮箱格式不对",
                "weak_password": "密码至少 8 位",
                "taken": "这个邮箱已经注册，直接登录",
                "mismatch": "两次输入的密码不一致",
                "bad_code": "验证码不对或已过期",
                "cooldown": "请稍后再获取验证码",
                "mail_off": "发信还没配置，暂时无法发送验证码",
                "mail_fail": "验证码发送失败，请稍后再试",
                "google_off": "Google 登录还没配置",
                "bad_google": "Google 登录没有通过",
            }
            self._note_login_fail()
            self._json({"error": messages.get(code, "请求无效"), "code": code}, 400)

    def _post_member(self, viewer: dict | None) -> None:
        if not viewer or not viewer.get("admin"):
            self._json({"error": "没有权限"}, 403)
            return
        try:
            body = self._read_body()
            days = int(body.get("days") or 0)
        except (json.JSONDecodeError, TypeError, ValueError):
            self._json({"error": "请求无效"}, 400)
            return
        user = accounts.set_member_days(str(body.get("email") or ""), days)
        if not user:
            self._json({"error": "没有这个用户"}, 404)
            return
        self._json({"ok": True, "user": user})

    def _post_billing(self, path: str, viewer: dict | None) -> None:
        if not viewer:
            self._json({"error": "请先登录", "code": "auth"}, 401)
            return
        if not stripe_billing.ready():
            self._json({"error": "在线付款还没配置", "code": "stripe_off"}, 503)
            return
        try:
            body = self._read_body()
        except (json.JSONDecodeError, ValueError, UnicodeError):
            body = {}
        base = self._public_base()
        customer = viewer.get("stripe_customer_id") or ""
        try:
            if path == "/api/billing/portal":
                if not customer:
                    self._json({"error": "还没有订阅记录", "code": "no_customer"}, 400)
                    return
                self._json({"url": stripe_billing.portal_url(customer, base)})
                return
            if viewer.get("stripe_subscription_id") and viewer.get("subscription_status") in accounts.PAID_STATUSES:
                self._json({"error": "已经在订阅中，可以在管理订阅里修改", "code": "already"}, 409)
                return
            if not customer:
                customer = stripe_billing.create_customer(viewer["email"], viewer["id"])
                accounts.set_stripe_customer(viewer["id"], customer)
            plan = str(body.get("plan") or "month")
            self._json({"url": stripe_billing.checkout_url(customer, viewer["id"], plan, base)})
        except stripe_billing.StripeError as exc:
            detail = str(exc)
            sys.stderr.write(f"stripe billing error: {detail}\n")
            text = detail.lower()
            if "permission" in text or "restricted" in text:
                self._json({"error": "这把密钥权限不够，请改用标准 Secret key", "code": "stripe_perm"}, 502)
                return
            self._json({"error": "付款页面暂时打不开，请稍后再试", "code": "stripe_fail"}, 502)

    def _post_stripe_webhook(self) -> None:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 1_000_000:
            self._json({"error": "bad payload"}, 400)
            return
        payload = self.rfile.read(length)
        try:
            event = stripe_billing.verify_event(payload, self.headers.get("Stripe-Signature") or "")
        except (stripe_billing.StripeError, ValueError, UnicodeError):
            self._json({"error": "bad signature"}, 400)
            return
        kind = str(event.get("type") or "")
        obj = (event.get("data") or {}).get("object") or {}
        try:
            if kind == "checkout.session.completed" and obj.get("mode") == "subscription":
                sub_id = str(obj.get("subscription") or "")
                hint = str(obj.get("client_reference_id") or (obj.get("metadata") or {}).get("user_id") or "")
                customer = str(obj.get("customer") or "")
                if sub_id:
                    try:
                        sub = stripe_billing.fetch_subscription(sub_id)
                        status = str(sub.get("status") or "active")
                        until = stripe_billing.period_end(sub)
                    except stripe_billing.StripeError:
                        status = "active"
                        until = ""
                    accounts.apply_subscription(customer, hint, sub_id, status, until)
            elif kind in {
                "customer.subscription.created",
                "customer.subscription.updated",
                "customer.subscription.deleted",
            }:
                accounts.apply_subscription(
                    str(obj.get("customer") or ""),
                    str((obj.get("metadata") or {}).get("user_id") or ""),
                    str(obj.get("id") or ""),
                    str(obj.get("status") or ""),
                    stripe_billing.period_end(obj),
                )
        except stripe_billing.StripeError as exc:
            sys.stderr.write(f"stripe webhook error: {exc}\n")
            self._json({"error": "retry"}, 500)
            return
        self._json({"received": True})

    def _post_watchlist(self, viewer: dict | None) -> None:
        if not viewer:
            self._json({"error": "请先登录", "code": "auth"}, 401)
            return
        try:
            body = self._read_body(16384)
        except (json.JSONDecodeError, ValueError, UnicodeError):
            self._json({"error": "请求无效", "code": "missing"}, 400)
            return
        try:
            symbols = accounts.set_watchlist(viewer["id"], body.get("symbols"))
        except ValueError:
            self._json({"error": "自选列表无效", "code": "bad_watch"}, 400)
            return
        self._json({"ok": True, "symbols": symbols})

    def _post_own_password(self, viewer: dict | None) -> None:
        if not viewer:
            self._json({"error": "请先登录", "code": "auth"}, 401)
            return
        try:
            body = self._read_body()
        except (json.JSONDecodeError, ValueError, UnicodeError):
            self._json({"error": "请求无效", "code": "missing"}, 400)
            return
        password = body.get("password") if isinstance(body.get("password"), str) else ""
        confirm = body.get("confirm") if isinstance(body.get("confirm"), str) else ""
        if password != confirm:
            self._json({"error": "两次输入的密码不一致", "code": "mismatch"}, 400)
            return
        try:
            ok = accounts.change_password(viewer["id"], password)
        except ValueError as exc:
            self._json({"error": "密码至少 8 位", "code": str(exc)}, 400)
            return
        if not ok:
            self._json({"error": "没有这个用户"}, 404)
            return
        self._json({"ok": True})

    def _post_admin_delete(self, viewer: dict | None) -> None:
        if not viewer or not viewer.get("admin"):
            self._json({"error": "没有权限"}, 403)
            return
        try:
            body = self._read_body()
            ok = accounts.delete_user(str(body.get("email") or ""), viewer["id"])
        except ValueError as exc:
            messages = {
                "self": "不能删除自己的管理员账号",
                "last_admin": "至少要留下一个管理员",
                "bad_email": "邮箱格式不对",
            }
            code = str(exc)
            self._json({"error": messages.get(code, "请求无效"), "code": code}, 400)
            return
        except (json.JSONDecodeError, TypeError, ValueError):
            self._json({"error": "请求无效"}, 400)
            return
        if not ok:
            self._json({"error": "没有这个用户"}, 404)
            return
        self._json({"ok": True})

    def _post_admin_password(self, viewer: dict | None) -> None:
        if not viewer or not viewer.get("admin"):
            self._json({"error": "没有权限"}, 403)
            return
        try:
            body = self._read_body()
            password = body.get("password") if isinstance(body.get("password"), str) else ""
            ok = accounts.set_password(str(body.get("email") or ""), password)
        except ValueError as exc:
            self._json({"error": "密码至少 8 位", "code": str(exc)}, 400)
            return
        except (json.JSONDecodeError, TypeError, ValueError):
            self._json({"error": "请求无效"}, 400)
            return
        if not ok:
            self._json({"error": "没有这个用户"}, 404)
            return
        self._json({"ok": True})

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        path = parsed.path
        if path == "/healthz":
            self._json({"ok": True})
            return
        if path in {"/favicon.svg", "/favicon.ico"}:
            self._send(200, (WEB_DIR / "favicon.svg").read_bytes(), "image/svg+xml")
            return
        if path in {"/", "/home", "/home.html"}:
            self._send_home()
            return
        if path == "/reset":
            self._send_login()
            return
        if path == "/api/auth/config":
            self._json({"google_client_id": accounts.google_client_id()})
            return
        viewer = self._viewer()
        if path in {"/login", "/login.html"}:
            if viewer:
                self._redirect("/app")
                return
            self._send_login()
            return
        if path in {"/account", "/account.html"}:
            if not viewer:
                self._send_login()
                return
            self._send(200, (WEB_DIR / "account.html").read_bytes(), "text/html; charset=utf-8")
            return
        if path in {"/admin", "/admin.html"}:
            if not viewer:
                self._send_login()
                return
            if not viewer.get("admin"):
                self._send(403, "只有管理员可以打开这一页".encode("utf-8"), "text/html; charset=utf-8")
                return
            self._send(200, (WEB_DIR / "admin.html").read_bytes(), "text/html; charset=utf-8")
            return
        if path == "/api/watchlist":
            if not viewer:
                self._json({"error": "请先登录", "code": "auth"}, 401)
                return
            saved = accounts.get_watchlist(viewer["id"])
            self._json({"symbols": saved or [], "saved": saved is not None})
            return
        if path == "/api/me":
            if not viewer:
                self._json({"error": "请先登录", "code": "auth"}, 401)
                return
            me = accounts.public_user(viewer)
            me["sessions"] = accounts.count_sessions(viewer["id"])
            me["billing_ready"] = stripe_billing.ready()
            me["has_customer"] = bool(viewer.get("stripe_customer_id"))
            self._json(me)
            return
        if path == "/api/billing/plans":
            if not viewer:
                self._json({"error": "请先登录", "code": "auth"}, 401)
                return
            plans = stripe_billing.public_plans() if stripe_billing.ready() else []
            self._json({"ready": stripe_billing.ready(), "plans": plans})
            return
        if path == "/api/admin/users":
            if not viewer or not viewer.get("admin"):
                self._json({"error": "没有权限"}, 403)
                return
            self._json({"users": accounts.list_users()})
            return
        if not viewer:
            self._reject()
            return
        if path in {"/app", "/index.html"}:
            self._send(200, (WEB_DIR / "index.html").read_bytes(), "text/html; charset=utf-8")
            return
        if path == "/i18n.js":
            self._send(200, (WEB_DIR / "i18n.js").read_bytes(), "text/javascript; charset=utf-8")
            return
        if path == "/app.js":
            self._send(200, (WEB_DIR / "app.js").read_bytes(), "text/javascript; charset=utf-8")
            return
        if path == "/ui.js":
            self._send(200, (WEB_DIR / "ui.js").read_bytes(), "text/javascript; charset=utf-8")
            return
        if path == "/api/search":
            params = parse_qs(parsed.query)
            query = (params.get("q") or [""])[0]
            limit = _query_int(params, "limit", 12, 1, 30)
            try:
                self._json({"items": _search_symbols(query, limit)})
            except (FuturesKlineError, OSError, ValueError) as exc:
                self._json({"error": str(exc)}, 500)
            return
        if path == "/api/quote":
            params = parse_qs(parsed.query)
            raw = (params.get("codes") or [""])[0]
            codes = []
            for part in raw.replace("，", ",").split(","):
                text = part.strip().upper()
                if not text:
                    continue
                text = resolve_symbol(text)
                if text not in codes:
                    codes.append(text)
                if len(codes) >= 60:
                    break
            quotes = _quotes(codes)
            returned = {quote["code"] for quote in quotes}
            self._json({"quotes": quotes, "missing": [code for code in codes if code not in returned], "market": _market()})
            return
        if path == "/api/indices":
            indices = [
                {
                    "symbol": quote["code"], "name": quote["name"], "price": quote["price"],
                    "change": quote["change"], "pct": quote["pct"], "updated_at": quote["updated_at"],
                    "state": quote["state"], "source": quote["source"],
                }
                for quote in _quotes(INDEX_SYMBOLS)
            ]
            self._json({"indices": indices, "market": _market()})
            return
        if path == "/api/spark":
            params = parse_qs(parsed.query)
            try:
                symbol = resolve_symbol((params.get("code") or params.get("symbol") or [SYMBOL])[0])
                self._json(_load_spark(symbol, viewer["id"]))
            except PaceError:
                self._json({"error": "看图太频繁，等几秒再试", "code": "pace"}, 429)
            except (FuturesKlineError, OSError, ValueError) as exc:
                self._json({"error": str(exc)}, 500)
            return
        if path in {"/api/chart", "/api/chart/live", "/api/history", "/api/profile"}:
            params = parse_qs(parsed.query)
            try:
                symbol = resolve_symbol((params.get("symbol") or [SYMBOL])[0])
                interval = (params.get("interval") or [DEFAULT_INTERVAL])[0].strip() or DEFAULT_INTERVAL
                if path == "/api/history":
                    before = _query_int(params, "before", 0, 1, 9_999_999_999_999)
                    self._json(self._with_access(_load_history(symbol, interval, before, viewer["id"])))
                    return
                if path == "/api/profile":
                    interval = market_store.normalize_interval(interval)
                    start = _query_int(params, "start", 0, 0, 9_999_999_999_999)
                    end = _query_int(params, "end", 0, 0, 9_999_999_999_999)
                    if not start or end < start or end - start >= (DEFAULT_LIMIT + 1) * interval_to_ms(interval):
                        self._json({"error": "热力图时间范围无效"}, 400)
                        return
                    self._json(_load_profile(symbol, interval, start, end, viewer["id"]))
                    return
                if path == "/api/chart/live":
                    after = _query_int(params, "after", 0, 0, 9_999_999_999_999)
                    self._json(self._with_access(_load_chart(symbol, interval, 5, viewer["id"], after)))
                    return
                limit = _query_int(params, "limit", DEFAULT_LIMIT, 60, 1500)
                self._json(self._with_access(_load_chart(symbol, interval, limit, viewer["id"])))
            except PaceError:
                self._json({"error": "看图太频繁，等几秒再试", "code": "pace"}, 429)
            except (FuturesKlineError, OSError, ValueError) as exc:
                LOG.warning("%s %s %s: %s", path, symbol, interval, exc)
                self._json({"error": str(exc), "code": "upstream"}, 502)
            return
        if path == "/api/minute":
            params = parse_qs(parsed.query)
            try:
                symbol = resolve_symbol((params.get("symbol") or [SYMBOL])[0])
                start = int((params.get("start") or ["0"])[0])
                end = int((params.get("end") or ["0"])[0])
            except (FuturesKlineError, TypeError, ValueError) as exc:
                self._json({"error": str(exc) if str(exc) else "时间范围无效"}, 400)
                return
            if start < 1 or end < start or end - start > MINUTE_MAX_SPAN_MS:
                self._json({"error": "时间范围无效"}, 400)
                return
            interval = (params.get("interval") or ["1m"])[0].strip() or "1m"
            if interval not in DRILL_INTERVALS:
                self._json({"error": "不支持这个展开周期"}, 400)
                return
            step = interval_to_ms(interval)
            estimate = (end - start) // step + 1
            if estimate > MINUTE_MAX_BARS:
                self._json({"error": "这个周期展开后太密，换一个更粗的再看"}, 400)
                return
            try:
                self._json(_load_minute(symbol, interval, start, end, viewer["id"]))
            except PaceError:
                self._json({"error": "看图太频繁，等几秒再试", "code": "pace"}, 429)
            except (FuturesKlineError, OSError, ValueError) as exc:
                self._json({"error": str(exc)}, 500)
            return
        self._json({"error": "not found"}, 404)


def _start_market_data() -> None:
    market_store.start(CLIENT)

    def load_exchange_info() -> None:
        try:
            CLIENT.list_usdt_symbols()
        except (FuturesKlineError, OSError, ValueError) as exc:
            LOG.warning("Could not load Binance exchange information: %s", exc)

    threading.Thread(target=load_exchange_info, name="firstmap-exchange-info", daemon=True).start()


def _setup_logging() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")


def _check_web_files() -> None:
    required = ("home.html", "index.html", "login.html", "app.js", "ui.js", "i18n.js")
    missing = [name for name in required if not (WEB_DIR / name).is_file()]
    if missing:
        raise SystemExit(f"{WEB_DIR} 缺少界面文件: {', '.join(missing)}")


def serve(host: str = HOST, port: int = PORT) -> None:
    _setup_logging()
    _check_web_files()
    with ThreadingHTTPServer((host, port), Handler) as server:
        _start_market_data()
        LOG.info("FirstMap listening on %s:%s", host, server.server_port)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            LOG.info("FirstMap stopped")


def _make_server() -> Tuple[ThreadingHTTPServer, int]:
    last = ""
    for port in range(PORT, PORT + 12):
        try:
            return ThreadingHTTPServer((HOST, port), Handler), port
        except OSError as exc:
            last = str(exc)
    raise SystemExit(f"端口 {PORT}-{PORT + 11} 都被占用: {last}")


def _try_webview():
    try:
        import webview  # type: ignore

        return webview
    except ImportError:
        return None


def main() -> None:
    _setup_logging()
    _check_web_files()
    server, port = _make_server()
    _start_market_data()
    url = f"http://{HOST}:{port}/"
    threading.Thread(target=server.serve_forever, name="firstmap-http", daemon=True).start()
    print("", flush=True)
    print("========================================", flush=True)
    print("  FirstMap · U本位 K线成交量热力", flush=True)
    print(f"  {url}", flush=True)
    print("========================================", flush=True)

    ui = _try_webview()
    if ui is not None:
        try:
            ui.create_window(
                "FirstMap · U本位 K线成交量热力",
                url,
                width=1520,
                height=920,
                min_size=(1100, 640),
                background_color="#10141c",
                text_select=False,
            )
            ui.start()
            server.shutdown()
            return
        except Exception as exc:  # noqa: BLE001
            print(f"原生窗口启动失败，改用浏览器：{exc}", flush=True)

    print("使用系统浏览器打开。可选: pip install pywebview", flush=True)
    threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        server.shutdown()


if __name__ == "__main__":
    main()

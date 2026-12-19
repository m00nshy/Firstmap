"""Stripe subscriptions over the plain REST API, so the server needs no extra package."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from urllib.parse import urlencode

API = "https://api.stripe.com/v1"
SIGNATURE_TOLERANCE_SEC = 300
PRICE_TTL_SEC = 600
_price_cache: dict[str, tuple[float, dict]] = {}
_price_lock = threading.Lock()


class StripeError(RuntimeError):
    pass


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def secret_key() -> str:
    return _env("FIRSTMAP_STRIPE_SECRET_KEY")


def webhook_secret() -> str:
    return _env("FIRSTMAP_STRIPE_WEBHOOK_SECRET")


def plan_prices() -> dict[str, str]:
    prices = {}
    month = _env("FIRSTMAP_STRIPE_PRICE_MONTH")
    year = _env("FIRSTMAP_STRIPE_PRICE_YEAR")
    if month:
        prices["month"] = month
    if year:
        prices["year"] = year
    return prices


def ready() -> bool:
    return bool(secret_key() and plan_prices())


def _flatten(data: dict, prefix: str = "") -> list[tuple[str, str]]:
    pairs: list[tuple[str, str]] = []
    for key, value in data.items():
        name = f"{prefix}[{key}]" if prefix else str(key)
        if isinstance(value, dict):
            pairs.extend(_flatten(value, name))
        elif isinstance(value, (list, tuple)):
            for index, item in enumerate(value):
                if isinstance(item, dict):
                    pairs.extend(_flatten(item, f"{name}[{index}]"))
                else:
                    pairs.append((f"{name}[{index}]", str(item)))
        elif isinstance(value, bool):
            pairs.append((name, "true" if value else "false"))
        elif value is not None:
            pairs.append((name, str(value)))
    return pairs


def _call(method: str, path: str, params: dict | None = None) -> dict:
    key = secret_key()
    if not key:
        raise StripeError("stripe_off")
    body = None
    url = API + path
    if params and method == "GET":
        url += "?" + urlencode(_flatten(params))
    elif params:
        body = urlencode(_flatten(params)).encode("utf-8")
    request = urllib.request.Request(url, data=body, method=method)
    request.add_header("Authorization", f"Bearer {key}")
    request.add_header("Content-Type", "application/x-www-form-urlencoded")
    try:
        with urllib.request.urlopen(request, timeout=20) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        try:
            detail = json.loads(exc.read().decode("utf-8")).get("error", {}).get("message", "")
        except (OSError, ValueError, AttributeError):
            detail = ""
        raise StripeError(detail or f"stripe http {exc.code}") from None
    except (OSError, ValueError) as exc:
        raise StripeError("stripe_unreachable") from exc


def price_info(price_id: str) -> dict | None:
    now = time.time()
    with _price_lock:
        hit = _price_cache.get(price_id)
        if hit and now - hit[0] < PRICE_TTL_SEC:
            return hit[1]
    try:
        data = _call("GET", f"/prices/{price_id}")
    except StripeError:
        return None
    recurring = data.get("recurring") or {}
    info = {
        "amount": data.get("unit_amount"),
        "currency": str(data.get("currency") or "").upper(),
        "interval": recurring.get("interval") or "",
        "count": recurring.get("interval_count") or 1,
    }
    with _price_lock:
        _price_cache[price_id] = (now, info)
    return info


def public_plans() -> list[dict]:
    plans = []
    for plan, price_id in plan_prices().items():
        info = price_info(price_id) or {}
        plans.append({"plan": plan, **info})
    return plans


def create_customer(email: str, user_id: int) -> str:
    data = _call("POST", "/customers", {"email": email, "metadata": {"user_id": str(user_id)}})
    return str(data["id"])


def checkout_url(customer_id: str, user_id: int, plan: str, base: str) -> str:
    price = plan_prices().get(plan)
    if not price:
        raise StripeError("bad_plan")
    uid = str(user_id)
    data = _call("POST", "/checkout/sessions", {
        "mode": "subscription",
        "customer": customer_id,
        "client_reference_id": uid,
        "line_items": [{"price": price, "quantity": 1}],
        "success_url": f"{base}/account?billing=success",
        "cancel_url": f"{base}/account?billing=cancel",
        "allow_promotion_codes": True,
        "managed_payments": {"enabled": False},
        "metadata": {"user_id": uid},
        "subscription_data": {"metadata": {"user_id": uid}},
    })
    return str(data["url"])


def portal_url(customer_id: str, base: str) -> str:
    data = _call("POST", "/billing_portal/sessions", {
        "customer": customer_id,
        "return_url": f"{base}/account",
    })
    return str(data["url"])


def fetch_subscription(subscription_id: str) -> dict:
    return _call("GET", f"/subscriptions/{subscription_id}")


def verify_event(payload: bytes, header: str) -> dict:
    secret = webhook_secret()
    if not secret:
        raise StripeError("webhook_off")
    stamp = ""
    signatures = []
    for part in (header or "").split(","):
        key, _, value = part.strip().partition("=")
        if key == "t":
            stamp = value
        elif key == "v1":
            signatures.append(value)
    if not stamp.isdigit() or not signatures:
        raise StripeError("bad_signature")
    if abs(time.time() - int(stamp)) > SIGNATURE_TOLERANCE_SEC:
        raise StripeError("bad_signature")
    signed = stamp.encode("ascii") + b"." + payload
    expect = hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    if not any(hmac.compare_digest(expect, sig) for sig in signatures):
        raise StripeError("bad_signature")
    event = json.loads(payload.decode("utf-8"))
    if not isinstance(event, dict):
        raise StripeError("bad_signature")
    return event


def period_end(subscription: dict) -> str:
    """API versions from 2025-03 moved the period end onto each subscription item."""
    end = subscription.get("current_period_end")
    if not end:
        items = (subscription.get("items") or {}).get("data") or []
        ends = [item.get("current_period_end") for item in items if item.get("current_period_end")]
        end = max(ends) if ends else None
    if not end:
        return ""
    return datetime.fromtimestamp(int(end), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

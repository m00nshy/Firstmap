import os
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable, List, NamedTuple, Optional, Mapping


class DisplayBalance(NamedTuple):
    asset: str
    free: Decimal
    locked: Decimal


def parse_amount(value: Any) -> Decimal:
    """Parse an exchange amount without using float."""
    if value is None:
        return Decimal("0")
    try:
        return Decimal(str(value))
    except InvalidOperation:
        return Decimal("0")


def nonzero_balances(balances: Iterable[Any]) -> List[DisplayBalance]:
    """Return assets that have free or locked quantity greater than zero."""
    visible: List[DisplayBalance] = []
    for balance in balances:
        asset = getattr(balance, "asset", None)
        if not asset:
            continue
        free = parse_amount(getattr(balance, "free", "0"))
        locked = parse_amount(getattr(balance, "locked", "0"))
        if free > 0 or locked > 0:
            visible.append(DisplayBalance(asset=str(asset), free=free, locked=locked))
    return visible


def ticker_price_value(ticker: Any) -> Optional[str]:
    """Unwrap Binance SDK oneOf ticker responses to a price string."""
    if ticker is None:
        return None
    price = getattr(ticker, "price", None)
    if price is not None:
        return str(price)
    actual = getattr(ticker, "actual_instance", None)
    if actual is None:
        return None
    if isinstance(actual, list):
        if not actual:
            return None
        return ticker_price_value(actual[0])
    nested = getattr(actual, "price", None)
    return str(nested) if nested is not None else None


def load_api_credentials(
    env: Optional[Mapping[str, str]] = None,
) -> tuple[Optional[str], Optional[str], Optional[str]]:
    """Read Binance keys. Returns (api_key, api_secret, error_message)."""
    source = env if env is not None else os.environ
    api_key = (source.get("BINANCE_API_KEY") or "").strip()
    api_secret = (source.get("BINANCE_API_SECRET") or "").strip()
    if api_key and api_secret:
        return api_key, api_secret, None
    missing = []
    if not api_key:
        missing.append("BINANCE_API_KEY")
    if not api_secret:
        missing.append("BINANCE_API_SECRET")
    return (
        None,
        None,
        "未设置环境变量：{}。账户查询需要密钥；公开行情仍可查询。".format(
            "、".join(missing)
        ),
    )

"""FirstMap accounts. The database lives outside the program folder."""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import secrets
import smtplib
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path

PBKDF2_ROUNDS = 200_000
SESSION_DAYS = 14
RESET_HOURS = 1
_LOCK = threading.Lock()


def app_root() -> Path:
    return Path(__file__).resolve().parent


def data_dir() -> Path:
    env = os.environ.get("FIRSTMAP_DATA", "").strip()
    if env:
        return Path(env)
    return app_root().parent / "firstmap-data"


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _plus(days: float = 0, hours: float = 0, minutes: float = 0) -> str:
    moment = datetime.now(timezone.utc) + timedelta(days=days, hours=hours, minutes=minutes)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _db_path() -> Path:
    folder = data_dir()
    folder.mkdir(parents=True, exist_ok=True)
    return folder / "accounts.sqlite3"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(_db_path(), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    return conn


def init() -> None:
    with _LOCK:
        conn = _connect()
        try:
            conn.executescript(
                """
                create table if not exists users (
                  id integer primary key autoincrement,
                  email text not null unique,
                  password_hash text not null,
                  created_at text not null,
                  member_until text not null default '',
                  stripe_customer_id text not null default '',
                  stripe_subscription_id text not null default '',
                  subscription_status text not null default '',
                  is_admin integer not null default 0
                );
                create table if not exists sessions (
                  token_hash text primary key,
                  user_id integer not null,
                  expires_at text not null
                );
                create table if not exists resets (
                  token_hash text primary key,
                  user_id integer not null,
                  expires_at text not null
                );
                create table if not exists email_codes (
                  email text primary key,
                  code_hash text not null,
                  expires_at text not null,
                  sent_at text not null
                );
                create table if not exists watchlists (
                  user_id integer primary key,
                  symbols text not null,
                  updated_at text not null
                );
                """
            )
            existing = {row[1] for row in conn.execute("pragma table_info(users)")}
            for name, ddl in (
                ("member_until", "text not null default ''"),
                ("stripe_customer_id", "text not null default ''"),
                ("stripe_subscription_id", "text not null default ''"),
                ("subscription_status", "text not null default ''"),
                ("is_admin", "integer not null default 0"),
            ):
                if name not in existing:
                    conn.execute(f"alter table users add column {name} {ddl}")
            conn.execute(
                """
                create index if not exists users_stripe_customer
                on users(stripe_customer_id)
                where stripe_customer_id != ''
                """
            )
            conn.commit()
        finally:
            conn.close()


def normalize_email(raw: str) -> str:
    return str(raw or "").strip().lower()


def valid_email(email: str) -> bool:
    if not email or len(email) > 120 or " " in email:
        return False
    local, sep, host = email.partition("@")
    return bool(sep and local and "." in host and "@" not in host)


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
    return f"pbkdf2${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        kind, salt_hex, digest_hex = stored.split("$")
        if kind != "pbkdf2":
            return False
        salt = bytes.fromhex(salt_hex)
        expect = bytes.fromhex(digest_hex)
    except (TypeError, ValueError):
        return False
    got = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
    return hmac.compare_digest(got, expect)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _user_from_row(row: sqlite3.Row | None) -> dict | None:
    if row is None:
        return None
    user = {
        "id": int(row["id"]),
        "email": row["email"],
        "admin": bool(row["is_admin"]),
        "member_until": row["member_until"] or "",
        "created_at": row["created_at"],
        "stripe_customer_id": row["stripe_customer_id"] or "",
        "stripe_subscription_id": row["stripe_subscription_id"] or "",
        "subscription_status": row["subscription_status"] or "",
    }
    user["member"] = is_member(user)
    return user


def is_member(user: dict | None) -> bool:
    if not user:
        return False
    if user.get("admin"):
        return True
    until = user.get("member_until") or ""
    return bool(until) and until > _now()


def public_user(user: dict) -> dict:
    return {
        "email": user["email"],
        "admin": bool(user["admin"]),
        "member": is_member(user),
        "member_until": user.get("member_until") or "",
        "created_at": user.get("created_at") or "",
        "subscription_status": user.get("subscription_status") or "",
        "subscribed": bool(user.get("stripe_subscription_id")),
    }


PAID_STATUSES = {"active", "trialing", "past_due"}


def user_by_id(user_id: int) -> dict | None:
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("select * from users where id = ?", (int(user_id),)).fetchone()
        finally:
            conn.close()
    return _user_from_row(row)


def set_stripe_customer(user_id: int, customer_id: str) -> None:
    with _LOCK:
        conn = _connect()
        try:
            conn.execute(
                "update users set stripe_customer_id = ? where id = ?",
                (customer_id, int(user_id)),
            )
            conn.commit()
        finally:
            conn.close()


def apply_subscription(customer_id: str, user_hint: str, subscription_id: str, status: str, until: str) -> bool:
    """Paid statuses extend member_until; ended ones leave it, so access runs to the paid date."""
    with _LOCK:
        conn = _connect()
        try:
            row = None
            if customer_id:
                row = conn.execute(
                    "select * from users where stripe_customer_id = ?", (customer_id,)
                ).fetchone()
            if row is None and str(user_hint or "").isdigit():
                row = conn.execute("select * from users where id = ?", (int(user_hint),)).fetchone()
            if row is None:
                return False
            member_until = row["member_until"] or ""
            if status in PAID_STATUSES and until and until > member_until:
                member_until = until
            conn.execute(
                """
                update users set stripe_customer_id = ?, stripe_subscription_id = ?,
                  subscription_status = ?, member_until = ?
                where id = ?
                """,
                (
                    customer_id or row["stripe_customer_id"] or "",
                    subscription_id or row["stripe_subscription_id"] or "",
                    status or row["subscription_status"] or "",
                    member_until,
                    row["id"],
                ),
            )
            conn.commit()
            return True
        finally:
            conn.close()


def _code_hash(email: str, code: str) -> str:
    return hashlib.sha256(f"{email}:{code}".encode("utf-8")).hexdigest()


def _parse_stamp(value: str) -> datetime:
    return datetime.strptime(value, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def prepare_register_code(email: str) -> str:
    email = normalize_email(email)
    if not valid_email(email):
        raise ValueError("bad_email")
    code = f"{secrets.randbelow(1_000_000):06d}"
    with _LOCK:
        conn = _connect()
        try:
            exists = conn.execute("select 1 from users where email = ?", (email,)).fetchone()
            if exists is not None:
                raise ValueError("taken")
            row = conn.execute("select sent_at from email_codes where email = ?", (email,)).fetchone()
            if row is not None:
                age = datetime.now(timezone.utc) - _parse_stamp(row["sent_at"])
                if age < timedelta(seconds=60):
                    raise ValueError("cooldown")
            conn.execute("delete from email_codes where expires_at <= ?", (_now(),))
            conn.execute(
                """
                insert into email_codes (email, code_hash, expires_at, sent_at)
                values (?, ?, ?, ?)
                on conflict(email) do update set
                  code_hash = excluded.code_hash,
                  expires_at = excluded.expires_at,
                  sent_at = excluded.sent_at
                """,
                (email, _code_hash(email, code), _plus(minutes=10), _now()),
            )
            conn.commit()
        finally:
            conn.close()
    return code


def revoke_register_code(email: str) -> None:
    email = normalize_email(email)
    with _LOCK:
        conn = _connect()
        try:
            conn.execute("delete from email_codes where email = ?", (email,))
            conn.commit()
        finally:
            conn.close()


def register(email: str, password: str, code: str) -> dict:
    email = normalize_email(email)
    if not valid_email(email):
        raise ValueError("bad_email")
    if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
        raise ValueError("weak_password")
    supplied = str(code or "").strip()
    if not supplied.isdigit() or len(supplied) != 6:
        raise ValueError("bad_code")
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "select code_hash, expires_at from email_codes where email = ?",
                (email,),
            ).fetchone()
            if row is None or row["expires_at"] <= _now():
                raise ValueError("bad_code")
            if not hmac.compare_digest(row["code_hash"], _code_hash(email, supplied)):
                raise ValueError("bad_code")
            count = conn.execute("select count(*) from users").fetchone()[0]
            conn.execute(
                """
                insert into users (email, password_hash, created_at, is_admin)
                values (?, ?, ?, ?)
                """,
                (email, hash_password(password), _now(), 1 if count == 0 else 0),
            )
            conn.execute("delete from email_codes where email = ?", (email,))
            conn.commit()
            saved = conn.execute("select * from users where email = ?", (email,)).fetchone()
            return _user_from_row(saved)
        except sqlite3.IntegrityError as exc:
            raise ValueError("taken") from exc
        finally:
            conn.close()


def google_client_id() -> str:
    return os.environ.get("FIRSTMAP_GOOGLE_CLIENT_ID", "").strip()


def login_google(email: str) -> dict:
    """Sign in with an email Google has already verified. Same email reuses the account."""
    email = normalize_email(email)
    if not valid_email(email):
        raise ValueError("bad_email")
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("select * from users where email = ?", (email,)).fetchone()
            if row is None:
                count = conn.execute("select count(*) from users").fetchone()[0]
                conn.execute(
                    """
                    insert into users (email, password_hash, created_at, is_admin)
                    values (?, ?, ?, ?)
                    """,
                    (email, hash_password(secrets.token_urlsafe(32)), _now(), 1 if count == 0 else 0),
                )
                conn.commit()
                row = conn.execute("select * from users where email = ?", (email,)).fetchone()
            return _user_from_row(row)
        finally:
            conn.close()


def authenticate(email: str, password: str) -> dict | None:
    email = normalize_email(email)
    if not valid_email(email) or not isinstance(password, str) or len(password) > 128:
        return None
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("select * from users where email = ?", (email,)).fetchone()
        finally:
            conn.close()
    if row is None or not verify_password(password, row["password_hash"]):
        return None
    return _user_from_row(row)


def create_session(user_id: int) -> str:
    token = secrets.token_urlsafe(32)
    with _LOCK:
        conn = _connect()
        try:
            conn.execute("delete from sessions where expires_at <= ?", (_now(),))
            conn.execute(
                "insert into sessions (token_hash, user_id, expires_at) values (?, ?, ?)",
                (_token_hash(token), int(user_id), _plus(days=SESSION_DAYS)),
            )
            conn.commit()
        finally:
            conn.close()
    return token


def drop_session(token: str) -> None:
    if not token:
        return
    with _LOCK:
        conn = _connect()
        try:
            conn.execute("delete from sessions where token_hash = ?", (_token_hash(token),))
            conn.commit()
        finally:
            conn.close()


def user_from_token(token: str) -> dict | None:
    if not token or len(token) > 256:
        return None
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                """
                select users.* from sessions
                join users on users.id = sessions.user_id
                where sessions.token_hash = ? and sessions.expires_at > ?
                """,
                (_token_hash(token), _now()),
            ).fetchone()
        finally:
            conn.close()
    return _user_from_row(row)


def count_sessions(user_id: int) -> int:
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "select count(*) from sessions where user_id = ? and expires_at > ?",
                (int(user_id), _now()),
            ).fetchone()
        finally:
            conn.close()
    return int(row[0])


def drop_other_sessions(user_id: int, keep_token: str) -> int:
    with _LOCK:
        conn = _connect()
        try:
            cur = conn.execute(
                "delete from sessions where user_id = ? and token_hash != ?",
                (int(user_id), _token_hash(keep_token or "")),
            )
            conn.commit()
            return cur.rowcount
        finally:
            conn.close()


def list_users() -> list[dict]:
    with _LOCK:
        conn = _connect()
        try:
            rows = conn.execute("select * from users order by id").fetchall()
        finally:
            conn.close()
    return [public_user(_user_from_row(row)) for row in rows]


def set_member_days(email: str, days: int) -> dict | None:
    email = normalize_email(email)
    until = "" if int(days) <= 0 else _plus(days=int(days))
    with _LOCK:
        conn = _connect()
        try:
            cur = conn.execute(
                "update users set member_until = ? where email = ?",
                (until, email),
            )
            conn.commit()
            if cur.rowcount < 1:
                return None
            row = conn.execute("select * from users where email = ?", (email,)).fetchone()
        finally:
            conn.close()
    return public_user(_user_from_row(row))


def change_password(user_id: int, password: str) -> bool:
    if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
        raise ValueError("weak_password")
    with _LOCK:
        conn = _connect()
        try:
            cur = conn.execute(
                "update users set password_hash = ? where id = ?",
                (hash_password(password), int(user_id)),
            )
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def delete_user(email: str, actor_id: int) -> bool:
    """Remove an account. The acting admin cannot remove themselves or the last admin."""
    email = normalize_email(email)
    if not valid_email(email):
        raise ValueError("bad_email")
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("select id, is_admin from users where email = ?", (email,)).fetchone()
            if row is None:
                return False
            if int(row["id"]) == int(actor_id):
                raise ValueError("self")
            if row["is_admin"]:
                admins = conn.execute("select count(*) from users where is_admin = 1").fetchone()[0]
                if admins <= 1:
                    raise ValueError("last_admin")
            user_id = int(row["id"])
            conn.execute("delete from sessions where user_id = ?", (user_id,))
            conn.execute("delete from resets where user_id = ?", (user_id,))
            conn.execute("delete from email_codes where email = ?", (email,))
            conn.execute("delete from watchlists where user_id = ?", (user_id,))
            conn.execute("delete from users where id = ?", (user_id,))
            conn.commit()
            return True
        finally:
            conn.close()


_WATCH_LIMIT = 60


def _watch_symbol(raw) -> str:
    text = str(raw or "").strip().upper().replace(" ", "")
    if text and not text.endswith("USDT"):
        text = f"{text}USDT"
    if not text.endswith("USDT") or len(text) < 6 or len(text) > 24:
        return ""
    if not text.isalnum():
        return ""
    return text


def normalize_watch(symbols) -> list[str]:
    if not isinstance(symbols, list):
        raise ValueError("bad_watch")
    out = []
    seen = set()
    for item in symbols:
        code = _watch_symbol(item)
        if not code or code in seen:
            continue
        seen.add(code)
        out.append(code)
        if len(out) >= _WATCH_LIMIT:
            break
    return out


def get_watchlist(user_id: int) -> list[str] | None:
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "select symbols from watchlists where user_id = ?",
                (int(user_id),),
            ).fetchone()
            if row is None:
                return None
            try:
                saved = json.loads(row["symbols"] or "[]")
            except json.JSONDecodeError:
                saved = []
            return normalize_watch(saved if isinstance(saved, list) else [])
        finally:
            conn.close()


def set_watchlist(user_id: int, symbols) -> list[str]:
    clean = normalize_watch(symbols)
    payload = json.dumps(clean, ensure_ascii=False)
    with _LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                insert into watchlists (user_id, symbols, updated_at)
                values (?, ?, ?)
                on conflict(user_id) do update set
                  symbols = excluded.symbols,
                  updated_at = excluded.updated_at
                """,
                (int(user_id), payload, _now()),
            )
            conn.commit()
            return clean
        finally:
            conn.close()


def set_password(email: str, password: str) -> bool:
    email = normalize_email(email)
    if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
        raise ValueError("weak_password")
    with _LOCK:
        conn = _connect()
        try:
            cur = conn.execute(
                "update users set password_hash = ? where email = ?",
                (hash_password(password), email),
            )
            if cur.rowcount < 1:
                return False
            user_id = conn.execute("select id from users where email = ?", (email,)).fetchone()[0]
            conn.execute("delete from sessions where user_id = ?", (user_id,))
            conn.execute("delete from resets where user_id = ?", (user_id,))
            conn.commit()
            return True
        finally:
            conn.close()


def start_reset(email: str) -> str | None:
    email = normalize_email(email)
    if not valid_email(email):
        return None
    token = secrets.token_urlsafe(32)
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute("select id from users where email = ?", (email,)).fetchone()
            if row is None:
                return None
            conn.execute("delete from resets where expires_at <= ? or user_id = ?", (_now(), row["id"]))
            conn.execute(
                "insert into resets (token_hash, user_id, expires_at) values (?, ?, ?)",
                (_token_hash(token), row["id"], _plus(hours=RESET_HOURS)),
            )
            conn.commit()
        finally:
            conn.close()
    return token


def apply_reset(token: str, password: str) -> bool:
    if not token or len(token) > 256:
        return False
    if not isinstance(password, str) or len(password) < 8 or len(password) > 128:
        raise ValueError("weak_password")
    with _LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "select user_id from resets where token_hash = ? and expires_at > ?",
                (_token_hash(token), _now()),
            ).fetchone()
            if row is None:
                return False
            conn.execute(
                "update users set password_hash = ? where id = ?",
                (hash_password(password), row["user_id"]),
            )
            conn.execute("delete from sessions where user_id = ?", (row["user_id"],))
            conn.execute("delete from resets where user_id = ?", (row["user_id"],))
            conn.commit()
            return True
        finally:
            conn.close()


def smtp_ready() -> bool:
    host = os.environ.get("FIRSTMAP_SMTP_HOST", "").strip()
    sender = os.environ.get("FIRSTMAP_SMTP_FROM", "").strip() or os.environ.get("FIRSTMAP_SMTP_USER", "").strip()
    return bool(host and sender)


def _send_mail(to_email: str, subject: str, body: str) -> bool:
    if not smtp_ready():
        return False
    host = os.environ.get("FIRSTMAP_SMTP_HOST", "").strip()
    sender = os.environ.get("FIRSTMAP_SMTP_FROM", "").strip() or os.environ.get("FIRSTMAP_SMTP_USER", "").strip()
    port = int(os.environ.get("FIRSTMAP_SMTP_PORT", "587") or "587")
    user = os.environ.get("FIRSTMAP_SMTP_USER", "").strip()
    password = os.environ.get("FIRSTMAP_SMTP_PASSWORD", "")
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = sender
    message["To"] = to_email
    message.set_content(body)
    try:
        with smtplib.SMTP(host, port, timeout=20) as smtp:
            smtp.starttls()
            if user:
                smtp.login(user, password)
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException, ValueError):
        return False
    return True


def try_send_code(to_email: str, code: str) -> bool:
    return _send_mail(
        to_email,
        "FirstMap 验证码",
        f"你的 FirstMap 注册验证码是 {code}，10 分钟内有效。\n\n如果不是你本人操作，忽略这封邮件。",
    )


def try_send_reset(to_email: str, link: str) -> bool:
    return _send_mail(
        to_email,
        "FirstMap password reset",
        "Use this link within one hour to set a new FirstMap password:\n"
        f"{link}\n\n"
        "If you did not ask for this, ignore the message.",
    )


init()

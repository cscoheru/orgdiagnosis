"""本地管理员账号与会话。

不依赖 Supabase：用户名/密码存在 SQLite（与项目库同一个文件），密码用
PBKDF2-SHA256 加盐哈希，登录成功后签发 HS256 JWT，放在 HttpOnly cookie 里。
"""
from __future__ import annotations

import hashlib
import hmac
import os
import secrets
import sqlite3
import time
from pathlib import Path

SESSION_COOKIE = "admin_session"
SESSION_DAYS = 7
PBKDF2_ITERATIONS = 260_000


def _db_path() -> str:
    return os.getenv("ADMIN_DB_PATH", "data/org_diagnosis.db")


def _connect() -> sqlite3.Connection:
    path = Path(_db_path())
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    return conn


def ensure_table() -> None:
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS admin_users (
                username      TEXT PRIMARY KEY,
                password_hash TEXT NOT NULL,
                created_at    TEXT NOT NULL,
                updated_at    TEXT NOT NULL
            )
            """
        )


def _hash_password(password: str, salt: bytes | None = None, iterations: int = PBKDF2_ITERATIONS) -> str:
    salt = salt or secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${digest.hex()}"


def create_or_update_user(username: str, password: str) -> None:
    ensure_table()
    username = username.strip()
    if not username or len(username) > 64:
        raise ValueError("用户名不能为空且不超过 64 字符")
    if len(password) < 8:
        raise ValueError("密码至少 8 位")
    now = time.strftime("%Y-%m-%dT%H:%M:%S")
    with _connect() as conn:
        conn.execute(
            """
            INSERT INTO admin_users (username, password_hash, created_at, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(username) DO UPDATE SET
                password_hash = excluded.password_hash,
                updated_at = excluded.updated_at
            """,
            (username, _hash_password(password), now, now),
        )


def get_user(username: str) -> sqlite3.Row | None:
    ensure_table()
    with _connect() as conn:
        return conn.execute(
            "SELECT * FROM admin_users WHERE username = ?", (username.strip(),)
        ).fetchone()


def list_usernames() -> list[str]:
    ensure_table()
    with _connect() as conn:
        rows = conn.execute("SELECT username FROM admin_users ORDER BY username").fetchall()
    return [row["username"] for row in rows]


def verify_password(username: str, password: str) -> bool:
    row = get_user(username)
    if row is None:
        # 用一次同等成本的哈希，避免通过响应时间枚举用户名
        _hash_password(password)
        return False
    try:
        scheme, iterations, salt_hex, digest_hex = row["password_hash"].split("$")
        if scheme != "pbkdf2_sha256":
            return False
        digest = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), int(iterations)
        )
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


def create_session(username: str) -> str:
    import jwt

    secret = os.getenv("AUTH_SECRET", "").strip()
    if not secret:
        raise RuntimeError("AUTH_SECRET 未配置，无法签发登录会话")
    now = int(time.time())
    return jwt.encode(
        {"sub": username, "iat": now, "exp": now + SESSION_DAYS * 86400},
        secret,
        algorithm="HS256",
    )


def decode_session(token: str) -> str | None:
    import jwt

    secret = os.getenv("AUTH_SECRET", "").strip()
    if not secret or not token:
        return None
    try:
        payload = jwt.decode(
            token,
            secret,
            algorithms=["HS256"],
            options={"require": ["exp", "sub"]},
        )
        return str(payload.get("sub") or "") or None
    except jwt.InvalidTokenError:
        return None

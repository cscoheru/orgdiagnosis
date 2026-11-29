"""本地管理员账号与会话的单元测试（不依赖数据库/网络）。"""
import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services import admin_auth  # noqa: E402
from app.middleware.auth import auth_enabled  # noqa: E402


def test_auth_enabled_fails_closed_in_production(monkeypatch):
    """生产模式漏配 AUTH_ENABLED 时必须默认开启，而不是默默放行。"""
    monkeypatch.delenv("AUTH_ENABLED", raising=False)
    monkeypatch.setenv("KERNEL_MODE", "production")
    assert auth_enabled() is True


def test_auth_enabled_defaults_off_for_local_demo(monkeypatch):
    monkeypatch.delenv("AUTH_ENABLED", raising=False)
    monkeypatch.setenv("KERNEL_MODE", "demo")
    assert auth_enabled() is False


def test_auth_enabled_explicit_override(monkeypatch):
    monkeypatch.setenv("KERNEL_MODE", "production")
    monkeypatch.setenv("AUTH_ENABLED", "false")
    assert auth_enabled() is False
    monkeypatch.setenv("AUTH_ENABLED", "true")
    assert auth_enabled() is True


def test_password_and_session(tmp_path, monkeypatch):
    monkeypatch.setenv("ADMIN_DB_PATH", str(tmp_path / "admin.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret")

    admin_auth.create_or_update_user("alice", "password123")
    assert admin_auth.verify_password("alice", "password123")
    assert not admin_auth.verify_password("alice", "wrong-password")
    assert not admin_auth.verify_password("nobody", "password123")

    token = admin_auth.create_session("alice")
    assert admin_auth.decode_session(token) == "alice"
    assert admin_auth.decode_session("not-a-jwt") is None


def test_update_password(tmp_path, monkeypatch):
    monkeypatch.setenv("ADMIN_DB_PATH", str(tmp_path / "admin.db"))
    monkeypatch.setenv("AUTH_SECRET", "test-secret")

    admin_auth.create_or_update_user("bob", "old-password")
    admin_auth.create_or_update_user("bob", "new-password")
    assert not admin_auth.verify_password("bob", "old-password")
    assert admin_auth.verify_password("bob", "new-password")
    assert admin_auth.list_usernames() == ["bob"]


def test_session_requires_secret(tmp_path, monkeypatch):
    monkeypatch.setenv("ADMIN_DB_PATH", str(tmp_path / "admin.db"))
    monkeypatch.delenv("AUTH_SECRET", raising=False)
    with pytest.raises(RuntimeError):
        admin_auth.create_session("alice")
    assert admin_auth.decode_session("whatever") is None


def test_short_password_rejected(tmp_path, monkeypatch):
    monkeypatch.setenv("ADMIN_DB_PATH", str(tmp_path / "admin.db"))
    with pytest.raises(ValueError):
        admin_auth.create_or_update_user("carol", "short")

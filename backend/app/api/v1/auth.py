"""管理员登录 / 登出 / 当前用户。"""
from __future__ import annotations

import os

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app.rate_limit import limiter
from app.services import admin_auth
from app.middleware.auth import auth_enabled

router = APIRouter(tags=["认证"])


class LoginPayload(BaseModel):
    username: str
    password: str


@router.post("/login", summary="管理员登录")
@limiter.limit("10/minute")
def login(request: Request, payload: LoginPayload):
    if not admin_auth.verify_password(payload.username, payload.password):
        raise HTTPException(401, "用户名或密码错误")
    try:
        token = admin_auth.create_session(payload.username)
    except RuntimeError as exc:
        raise HTTPException(500, str(exc)) from exc

    response = JSONResponse({"username": payload.username})
    response.set_cookie(
        admin_auth.SESSION_COOKIE,
        token,
        max_age=admin_auth.SESSION_DAYS * 86400,
        httponly=True,
        # 生产必须 true；本地 http://localhost 调试可显式设 AUTH_COOKIE_SECURE=false
        secure=os.getenv("AUTH_COOKIE_SECURE", "true").strip().lower() != "false",
        samesite="lax",
        path="/",
    )
    return response


@router.post("/logout", summary="退出登录")
def logout():
    response = JSONResponse({"ok": True})
    response.delete_cookie(admin_auth.SESSION_COOKIE, path="/")
    return response


@router.get("/me", summary="当前登录用户")
def me(request: Request):
    username = getattr(request.state, "admin_user", None)
    if username:
        return {"username": username}
    # 本地开发关闭鉴权时，前端守卫不应把页面重定向到登录页
    if not auth_enabled():
        return {"username": "dev"}
    raise HTTPException(401, "未登录")

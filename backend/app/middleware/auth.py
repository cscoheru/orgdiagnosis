"""认证中间件。

管理员登录由本地账号体系完成（用户名/密码 + HttpOnly JWT cookie）。
受访者不登录，公开作答前缀由 URL 里的 token 自证，中间件放行。

AUTH_ENABLED=false 时保持向后兼容（本地开发）；生产必须设为 true。
"""
import os
from fastapi import Request, status
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.services import admin_auth

# 不需要登录的路径
PUBLIC_PATHS = {
    "/health",
    "/api/health",
    "/api/auth/login",
    "/api/auth/logout",
}

# 受访者填写页的前缀：凭据是 URL 里的 invite_token / share_token，
# 由各路由自己校验（404 无效、403 未发布、410 已关闭）。
PUBLIC_PREFIXES = (
    "/api/v1/assessment/surveys/public/",
)


def is_public_path(path: str) -> bool:
    return path in PUBLIC_PATHS or path.startswith(PUBLIC_PREFIXES)


def auth_enabled() -> bool:
    """鉴权是否开启。

    显式配置优先；未配置时按运行模式决定：production 默认开启（fail-closed），
    本地 demo 默认关闭，避免开发时每次都要登录。
    """
    raw = os.getenv("AUTH_ENABLED", "").strip().lower()
    if raw in ("true", "1", "yes", "on"):
        return True
    if raw in ("false", "0", "no", "off"):
        return False
    return os.getenv("KERNEL_MODE", "demo").strip().lower() == "production"


def _token_from_request(request: Request) -> str:
    cookie = request.cookies.get(admin_auth.SESSION_COOKIE, "")
    if cookie:
        return cookie
    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        return auth_header[7:].strip()
    return ""


def get_current_user_id(request: Request) -> str | None:
    """当前登录用户名（未登录返回 None）。"""
    return getattr(request.state, "user_id", None)


class AuthMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        path = request.url.path

        if is_public_path(path):
            return await call_next(request)

        # CORS 预检放行
        if request.method == "OPTIONS":
            return await call_next(request)

        auth_on = auth_enabled()
        if not auth_on:
            return await call_next(request)

        # 启动时的 seed / 内部健康检查会直接请求 127.0.0.1:8000。
        # 只放行「来源是本机且没有任何代理头」的请求：经 nginx 进来的请求
        # 一定带 X-Forwarded-For / X-Real-IP，无法用它伪造本机身份。
        client_host = request.client.host if request.client else ""
        is_internal = (
            client_host in ("127.0.0.1", "::1")
            and not request.headers.get("x-forwarded-for")
            and not request.headers.get("x-real-ip")
        )
        if is_internal:
            return await call_next(request)

        token = _token_from_request(request)
        if not token:
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={"detail": "请先登录"},
            )

        username = admin_auth.decode_session(token)
        if not username:
            return JSONResponse(
                status_code=status.HTTP_401_UNAUTHORIZED,
                content={"detail": "登录已过期，请重新登录"},
            )

        request.state.user_id = username
        request.state.admin_user = username
        return await call_next(request)

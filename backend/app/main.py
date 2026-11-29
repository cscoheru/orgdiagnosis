"""
五维诊断 API - 主入口
"""
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from contextlib import asynccontextmanager
import logging
import os
import time

from app.config import settings
from app.api.router import api_router
from app.models.schemas import HealthResponse
from app.middleware.auth import AuthMiddleware, auth_enabled

# Rate limiting（实例放在 app/rate_limit.py，路由模块共用同一个）
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from app.rate_limit import limiter

# 配置日志
logging.basicConfig(
    level=logging.DEBUG if settings.DEBUG else logging.INFO,
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s"
)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """应用生命周期管理"""
    logger.info(f"{settings.APP_NAME} v{settings.APP_VERSION} starting...")
    logger.info(f"Supabase: {'configured' if settings.SUPABASE_URL else 'not configured'}")
    auth_on = auth_enabled()
    if auth_on and not os.getenv("AUTH_SECRET", "").strip():
        # 生产漏配 AUTH_SECRET 时绝不能“先起来再说”：登录会 500，
        # 而所有会话校验都失效。宁可启动失败，让部署当场暴露。
        raise RuntimeError(
            "AUTH_SECRET 未配置：已启用鉴权，拒绝启动。"
            "请在 backend/.env 设置 AUTH_SECRET，或显式设 AUTH_ENABLED=false（仅限本地）。"
        )
    logger.info(f"Auth: {'ENABLED' if auth_on else 'DISABLED (local/demo only)'}")

    # 初始化内核数据库
    from app.kernel.database import init_kernel_db, close_kernel_db, get_db
    from app.kernel.config import kernel_settings
    logger.info(f"Kernel: mode={kernel_settings.KERNEL_MODE}, database={kernel_settings.ARANGO_DATABASE}")
    init_kernel_db()

    # 元模型：先 seed 再 upgrade，demo 与 production 都跑。
    # upgrade_meta_models 只做字段/枚举合并，遇到**不存在**的模型会直接 skip，
    # 所以单靠 upgrade 在全新库（或新增模型的版本）里永远建不出模型。
    # seed_all_meta_models 对每个模型独立 try/except、已存在即跳过，可重复执行。
    try:
        from scripts.seed_meta_models import seed_all_meta_models, upgrade_meta_models
        seed_all_meta_models()
        upgrade_meta_models()
        mode = "demo" if kernel_settings.is_demo_mode else "production"
        logger.info(f"Kernel: meta-models seeded + upgraded ({mode} mode)")
    except Exception as e:
        logger.warning(f"Kernel: failed to seed/upgrade meta-models: {e}")

    # Seed metric library (both demo and production, dedup logic prevents duplicates)
    if kernel_settings.is_demo_mode:

        # Seed Agent blueprints (logic nodes + benchmark templates)
        try:
            from app.agent.seed_blueprints import seed_all as seed_generic_blueprints
            seed_generic_blueprints(verbose=False)
            logger.info("Kernel: agent blueprints seeded (demo mode)")
        except Exception as e:
            logger.warning(f"Kernel: failed to seed agent blueprints: {e}")

        # Seed real PPTX-based benchmarks (domain-specific nodes + templates)
        try:
            from app.agent.seed_real_benchmarks import seed_domain_nodes, seed_real_benchmarks
            from app.agent.blueprint_service import BlueprintService
            db = get_db()
            svc = BlueprintService(db)
            node_id_map = seed_domain_nodes(svc)
            seed_real_benchmarks(svc, node_id_map)
            logger.info("Kernel: real benchmarks seeded (demo mode)")
        except Exception as e:
            logger.warning(f"Kernel: failed to seed real benchmarks: {e}")

    # Seed metric library (performance metrics templates) via background thread
    # Must run AFTER server is ready to accept HTTP requests
    # Dedup logic ensures no duplicates on restart
    import threading
    def _seed_metric_library_thread():
        import time
        time.sleep(3)  # Wait for server to be ready
        try:
            import scripts.seed_metric_library as seed_ml
            cat_ok = seed_ml.seed_categories(verbose=False)
            tpl_ok, tpl_total = seed_ml.seed_templates(verbose=False)
            logger.info(f"Kernel: metric library seeded ({cat_ok} categories, {tpl_ok}/{tpl_total} templates)")
        except Exception as e:
            logger.warning(f"Kernel: failed to seed metric library: {e}")
    threading.Thread(target=_seed_metric_library_thread, daemon=True).start()

    # 注册内置工具和 hook（装饰器在 import 时自动执行）
    try:
        import app.tools.builtin  # noqa: F401
        import app.hooks.builtin  # noqa: F401
        logger.info("Plugins: tools and hooks registered")
    except Exception as e:
        logger.warning(f"Plugins: failed to register tools/hooks: {e}")

    yield

    close_kernel_db()
    logger.info("👋 应用关闭")


# 创建应用
app = FastAPI(
    title=settings.APP_NAME,
    version=settings.APP_VERSION,
    description="企业组织诊断系统后端 API",
    lifespan=lifespan,
)
# FastAPI() 不接受 state= 关键字参数；slowapi 的约定是把 limiter 挂到
# app.state 上，装饰器运行时通过 request.app.state.limiter 取回。
app.state.limiter = limiter

# Rate limit exceeded handler
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

# CORS 配置
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 认证中间件 (通过 AUTH_ENABLED=true 启用)
app.add_middleware(AuthMiddleware)


# 请求日志中间件
@app.middleware("http")
async def log_requests(request: Request, call_next):
    start_time = time.time()
    response = await call_next(request)
    process_time = (time.time() - start_time) * 1000

    logger.info(
        f"{request.method} {request.url.path} - "
        f"{response.status_code} - {process_time:.2f}ms"
    )
    return response


# 异常处理
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.error(f"全局异常: {str(exc)}", exc_info=True)
    return JSONResponse(
        status_code=500,
        content={
            "success": False,
            "error": "服务器内部错误",
        }
    )


# 注册路由
app.include_router(api_router, prefix="/api")


# 健康检查
@app.get("/api/health")
async def health_check():
    """健康检查端点"""
    return {
        "status": "healthy",
        "service": settings.APP_NAME,
        "version": settings.APP_VERSION
    }


@app.get("/health")
async def health_check_simple():
    """简单健康检查（Render 兼容）"""
    return {"status": "ok"}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "app.main:app",
        host="0.0.0.0",
        port=8000,
        reload=settings.DEBUG
    )

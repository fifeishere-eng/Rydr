import os
from contextlib import asynccontextmanager
from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.exceptions import (
    BusRideException,
    build_redacted_internal_error_response,
    busride_exception_handler,
    general_exception_handler,
)
from app.core.logging import logger, setup_logging
from app.core.security import FIREBASE_AVAILABLE
from app.schemas.response import BaseResponse

setup_logging()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    artifact_dir = settings.graph_artifact_dir
    os.makedirs(artifact_dir, exist_ok=True)
    cors_origins = settings.cors_origin_list
    logger.info(
        "Rydr API starting (env=%s, version=%s, database_url_set=%s, direct_url_set=%s, "
        "redis_configured=%s, firebase_ready=%s, admin_key_configured=%s, graph_artifact_dir=%s, cors_origins=%d)",
        settings.ENVIRONMENT,
        settings.VERSION,
        bool(settings.DATABASE_URL),
        bool(settings.DATABASE_DIRECT_URL),
        not settings.REDIS_URL.startswith("redis://localhost"),
        FIREBASE_AVAILABLE,
        bool((settings.RYDR_ADMIN_API_KEY or "").strip()),
        artifact_dir,
        len(cors_origins),
    )
    if settings.ENVIRONMENT.lower() in ("staging", "production") and not cors_origins:
        logger.warning(
            "CORS_ORIGINS is empty in %s environment; browser cross-origin requests will be blocked.",
            settings.ENVIRONMENT,
        )
    yield
    logger.info("Rydr API shutting down cleanly")


app = FastAPI(
    title="Rydr API",
    description="API for Rydr — public transportation discovery, route planning and navigation for Lagos, Nigeria",
    version=settings.VERSION,
    lifespan=lifespan,
)

class _CORSafeExceptionMiddleware:
    """
    ASGI middleware registered INSIDE CORSMiddleware so unhandled exceptions become
    redacted HTTP 500 JSON responses BEFORE exiting CORSMiddleware.
    Without this, Starlette's outer ServerErrorMiddleware handles 500s outside
    CORSMiddleware, stripping Access-Control-Allow-Origin and making browsers
    surface server errors as opaque ERR_NETWORK failures.
    """

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        response_started = False

        async def send_wrapper(message):
            nonlocal response_started
            if message.get("type") == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except Exception as exc:
            if response_started:
                raise
            method = scope.get("method", "HTTP")
            path = scope.get("path", "")
            response = build_redacted_internal_error_response(method, path, exc)
            await response(scope, receive, send)


# Exception Handlers
app.add_exception_handler(BusRideException, busride_exception_handler)
app.add_exception_handler(Exception, general_exception_handler)

# Middleware execution order (last added = outermost):
# CORSMiddleware -> _CORSafeExceptionMiddleware -> ExceptionMiddleware -> Routes
app.add_middleware(_CORSafeExceptionMiddleware)

# Production-safe CORS: never combine wildcard '*' with allow_credentials=True
_cors_origins = settings.cors_origin_list
_allow_credentials = "*" not in _cors_origins
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)

from app.api.routers import auth, dashboard, search, location, routing, admin_graph, admin_ops, telemetry

app.include_router(auth.router, prefix=settings.API_V1_STR)
app.include_router(dashboard.router, prefix=settings.API_V1_STR)
app.include_router(search.router, prefix=settings.API_V1_STR)
app.include_router(location.router, prefix=settings.API_V1_STR)
app.include_router(routing.router, prefix=settings.API_V1_STR)
app.include_router(admin_graph.router, prefix=settings.API_V1_STR + "/admin/graph")
app.include_router(admin_ops.router, prefix=settings.API_V1_STR)
app.include_router(telemetry.router, prefix=settings.API_V1_STR)


@app.get("/health", response_model=BaseResponse[dict])
def health_check():
    return BaseResponse(success=True, message="OK", data={"status": "healthy", "service": "Rydr API"})


@app.get("/ready", response_model=BaseResponse[dict])
def ready_check(db: Session = Depends(get_db)):
    db_ok = False
    db_error_type = None
    try:
        db.execute(text("SELECT 1"))
        db_ok = True
    except Exception as exc:
        db_error_type = exc.__class__.__name__
        logger.warning("Readiness DB check failed (%s)", db_error_type)

    redis_ok = False
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=2.0, socket_timeout=2.0)
        try:
            if r.ping():
                redis_ok = True
        finally:
            r.close()
    except Exception as exc:
        logger.warning("Readiness Redis check failed (%s)", exc.__class__.__name__)

    redis_required = settings.require_redis_ready
    is_ready = db_ok and (redis_ok or not redis_required)

    payload = {
        "status": "ready" if is_ready else "not_ready",
        "database": "connected" if db_ok else f"unavailable ({db_error_type})",
        "redis": "connected" if redis_ok else "unavailable",
    }
    if not is_ready:
        return JSONResponse(
            status_code=503,
            content=BaseResponse(
                success=False,
                message="Service dependencies not ready",
                data=payload,
            ).model_dump(),
        )
    return BaseResponse(success=True, message="Ready", data=payload)


@app.get("/live", response_model=BaseResponse[dict])
def live_check():
    return BaseResponse(success=True, message="Live", data={"status": "live"})

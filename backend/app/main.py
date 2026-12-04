from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.database import get_db
from app.core.exceptions import BusRideException, busride_exception_handler, general_exception_handler
from app.schemas.response import BaseResponse
from app.core.logging import setup_logging

setup_logging()

app = FastAPI(
    title="Rydr API",
    description="API for Rydr — public transportation discovery, route planning and navigation for Lagos, Nigeria",
    version=settings.VERSION,
)

# Exception Handlers
app.add_exception_handler(BusRideException, busride_exception_handler)
app.add_exception_handler(Exception, general_exception_handler)

# Set up CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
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
    db_detail = "ok"
    try:
        db.execute(text("SELECT 1"))
        db_ok = True
    except Exception as exc:
        db_detail = str(exc)

    redis_status = "unavailable"
    try:
        import redis

        r = redis.from_url(settings.REDIS_URL, socket_connect_timeout=0.5, socket_timeout=0.5)
        if r.ping():
            redis_status = "connected"
    except Exception:
        redis_status = "unavailable"

    payload = {
        "status": "ready" if db_ok else "not_ready",
        "database": "connected" if db_ok else f"error: {db_detail}",
        "redis": redis_status,
    }
    if not db_ok:
        return JSONResponse(
            status_code=503,
            content=BaseResponse(success=False, message="Database not ready", data=payload).model_dump(),
        )
    return BaseResponse(success=True, message="Ready", data=payload)


@app.get("/live", response_model=BaseResponse[dict])
def live_check():
    return BaseResponse(success=True, message="Live", data={"status": "live"})

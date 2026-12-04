import datetime
from typing import List, Dict, Any
from fastapi import APIRouter, BackgroundTasks, Depends, status
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session
from app.core.database import SessionLocal, get_db
from app.models.operations import TelemetryRecord

router = APIRouter(
    prefix="/telemetry",
    tags=["Telemetry"],
)

SENSITIVE_LOCATION_KEYS = {
    "latitude",
    "longitude",
    "lat",
    "lng",
    "raw_location",
    "coords",
    "gps_coordinates",
}


class TelemetryPayload(BaseModel):
    schema_version: str
    app_version: str
    build_number: str
    platform: str
    device_model: str
    os_version: str

    trace_id: str
    session_id: str

    event_type: str
    timestamp: str

    data: Dict[str, Any] = Field(default_factory=dict)


class TelemetryBatchRequest(BaseModel):
    events: List[TelemetryPayload] = Field(default_factory=list)
    logs: List[Dict[str, Any]] = Field(default_factory=list)


def _strip_sensitive_fields(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {
            k: _strip_sensitive_fields(v)
            for k, v in obj.items()
            if k.lower() not in SENSITIVE_LOCATION_KEYS
        }
    if isinstance(obj, list):
        return [_strip_sensitive_fields(item) for item in obj]
    return obj


def apply_privacy_filter(event: TelemetryPayload) -> TelemetryPayload:
    """Recursively remove any raw GPS coordinates if they accidentally leaked into payload data."""
    event.data = _strip_sensitive_fields(event.data)
    return event


def normalize_event(event: TelemetryPayload) -> Dict[str, Any]:
    try:
        dt = datetime.datetime.fromisoformat(event.timestamp.replace("Z", "+00:00"))
    except ValueError:
        dt = datetime.datetime.now(datetime.timezone.utc)

    return {
        **event.model_dump(),
        "ingested_at": datetime.datetime.now(datetime.timezone.utc),
        "event_timestamp": dt,
    }


def persist_telemetry_batch(batch: TelemetryBatchRequest, db: Session) -> int:
    saved = 0
    for event in batch.events:
        safe_event = apply_privacy_filter(event)
        normalized = normalize_event(safe_event)
        record = TelemetryRecord(
            schema_version=normalized["schema_version"],
            app_version=normalized["app_version"],
            build_number=normalized["build_number"],
            platform=normalized["platform"],
            device_model=normalized["device_model"],
            os_version=normalized["os_version"],
            trace_id=normalized["trace_id"],
            session_id=normalized["session_id"],
            event_type=normalized["event_type"],
            event_timestamp=normalized["event_timestamp"],
            ingested_at=normalized["ingested_at"],
            payload=normalized["data"],
        )
        db.add(record)
        saved += 1
    if saved > 0:
        db.commit()
    return saved


def process_telemetry_batch(batch: TelemetryBatchRequest):
    db = SessionLocal()
    try:
        persist_telemetry_batch(batch, db)
    finally:
        db.close()


@router.post("/batch", status_code=status.HTTP_202_ACCEPTED)
async def ingest_telemetry_batch(
    request: TelemetryBatchRequest,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
):
    """
    Ingests a batch of privacy-filtered telemetry events and logs.
    Persists events asynchronously unless executed synchronously in test mode.
    """
    # Persist immediately within the request's DB session when small batch (<50) so tests & low-volume devices
    # get durable persistence cleanly; offload larger batches to background tasks.
    if len(request.events) <= 50:
        saved_count = persist_telemetry_batch(request, db)
        return {"status": "accepted", "events_persisted": saved_count}

    background_tasks.add_task(process_telemetry_batch, request)
    return {"status": "accepted", "events_queued": len(request.events)}

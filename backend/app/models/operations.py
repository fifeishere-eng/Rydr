from sqlalchemy import Column, String, Float, DateTime, Text, JSON
from sqlalchemy.sql import func
from .base import Base


class TelemetryRecord(Base):
    __tablename__ = "telemetry_records"

    schema_version = Column(String, nullable=False)
    app_version = Column(String, nullable=False)
    build_number = Column(String, nullable=False)
    platform = Column(String, nullable=False, index=True)
    device_model = Column(String, nullable=True)
    os_version = Column(String, nullable=True)
    trace_id = Column(String, nullable=False, index=True)
    session_id = Column(String, nullable=False, index=True)
    event_type = Column(String, nullable=False, index=True)
    event_timestamp = Column(DateTime(timezone=True), nullable=False)
    ingested_at = Column(DateTime(timezone=True), server_default=func.now())
    payload = Column(JSON, nullable=False)  # Privacy-filtered (no raw GPS coordinates)


class OperationalIncident(Base):
    __tablename__ = "operational_incidents"

    code = Column(String, unique=True, nullable=False, index=True)  # e.g., INC-2041
    title = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    severity = Column(String, default="Medium", nullable=False, index=True)  # Low, Medium, High, Critical
    status = Column(String, default="Active", nullable=False, index=True)    # Active, Scheduled, Investigating, Resolved
    city = Column(String, default="Lagos", nullable=False, index=True)
    affected_route_ids = Column(JSON, nullable=True)
    affected_stop_ids = Column(JSON, nullable=True)
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    reported_by = Column(String, nullable=True)
    resolved_at = Column(DateTime(timezone=True), nullable=True)


class OperationalSetting(Base):
    __tablename__ = "operational_settings"

    key = Column(String, unique=True, nullable=False, index=True)
    value = Column(JSON, nullable=False)
    category = Column(String, default="general", nullable=False)
    description = Column(Text, nullable=True)
    updated_by = Column(String, nullable=True)

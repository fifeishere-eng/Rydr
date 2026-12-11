from sqlalchemy import Column, String, Float, ForeignKey, Integer, Boolean, DateTime, Text, JSON
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from .base import Base, GeoPoint


class DataSource(Base):
    __tablename__ = "data_sources"

    code = Column(String, unique=True, nullable=False, index=True)
    name = Column(String, nullable=False)
    source_type = Column(String, nullable=False)  # gtfs, csv, json, curated, api, osm
    license = Column(String, nullable=True)
    attribution = Column(String, nullable=True)
    access_method = Column(String, nullable=True)
    url = Column(String, nullable=True)
    coverage_area = Column(String, default="Lagos State", nullable=False)
    refresh_policy = Column(String, nullable=True)
    status = Column(String, default="active", nullable=False)  # active, degraded, disabled, pending_credentials
    last_synced_at = Column(DateTime(timezone=True), nullable=True)


class IngestionJob(Base):
    __tablename__ = "ingestion_jobs"

    data_source_id = Column(String, ForeignKey("data_sources.id"), nullable=True, index=True)
    source_name = Column(String, nullable=False)
    import_method = Column(String, nullable=False)  # json, csv, gtfs, curated, api
    status = Column(String, default="pending", nullable=False, index=True)  # pending, running, completed, completed_with_warnings, failed
    records_received = Column(Integer, default=0, nullable=False)
    records_imported = Column(Integer, default=0, nullable=False)
    records_skipped = Column(Integer, default=0, nullable=False)
    conflicts_detected = Column(Integer, default=0, nullable=False)
    quality_score = Column(Float, default=0.0, nullable=False)
    error_summary = Column(Text, nullable=True)
    report_payload = Column(JSON, nullable=True)
    started_at = Column(DateTime(timezone=True), server_default=func.now())
    completed_at = Column(DateTime(timezone=True), nullable=True)

    data_source = relationship("DataSource")


class VerificationRecord(Base):
    __tablename__ = "verification_records"

    entity_type = Column(String, nullable=False, index=True)  # bus_stop, route, edge, fare
    entity_id = Column(String, nullable=False, index=True)
    verification_status = Column(String, nullable=False)  # verified, provider_supplied, estimated, unverified, disputed
    confidence_score = Column(Float, default=0.5, nullable=False)
    verified_by = Column(String, nullable=True)
    verified_at = Column(DateTime(timezone=True), server_default=func.now())
    notes = Column(Text, nullable=True)
    source_id = Column(String, ForeignKey("data_sources.id"), nullable=True)

    source = relationship("DataSource")


class TransportMode(Base):
    __tablename__ = "transport_modes"

    code = Column(String, unique=True, nullable=False, index=True)  # walk, danfo, brt, keke, ferry, bus
    name = Column(String, nullable=False)
    default_speed_kmh = Column(Float, default=15.0, nullable=False)
    base_fare_ngn = Column(Float, default=0.0, nullable=False)
    per_km_fare_ngn = Column(Float, default=20.0, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)


class TransportOperator(Base):
    __tablename__ = "transport_operators"

    code = Column(String, unique=True, nullable=False, index=True)  # lamata, nurtw, lbsl, lagferry
    name = Column(String, nullable=False)
    operator_type = Column(String, nullable=False)  # public_agency, union, private_operator
    city = Column(String, default="Lagos", nullable=False, index=True)
    website = Column(String, nullable=True)
    verification_status = Column(String, default="verified", nullable=False)


class ServiceCalendar(Base):
    __tablename__ = "service_calendars"

    code = Column(String, unique=True, nullable=False, index=True)  # weekday, weekend, daily, holiday_2026
    name = Column(String, nullable=False)
    description = Column(Text, nullable=True)
    city = Column(String, default="Lagos", nullable=False, index=True)
    monday = Column(Boolean, default=True, nullable=False)
    tuesday = Column(Boolean, default=True, nullable=False)
    wednesday = Column(Boolean, default=True, nullable=False)
    thursday = Column(Boolean, default=True, nullable=False)
    friday = Column(Boolean, default=True, nullable=False)
    saturday = Column(Boolean, default=False, nullable=False)
    sunday = Column(Boolean, default=False, nullable=False)
    start_date = Column(String, nullable=True)  # YYYY-MM-DD
    end_date = Column(String, nullable=True)    # YYYY-MM-DD
    exception_dates = Column(JSON, nullable=True)  # list of YYYY-MM-DD excluded/special dates
    status = Column(String, default="active", nullable=False)  # active, scheduled, draft, archived


class BusStopAlias(Base):
    __tablename__ = "bus_stop_aliases"

    bus_stop_id = Column(String, ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False, index=True)
    alias = Column(String, nullable=False, index=True)
    weight = Column(Float, default=1.0, nullable=False)

    bus_stop = relationship("BusStop", back_populates="aliases")


class BusStop(Base):
    __tablename__ = "bus_stops"

    name = Column(String, nullable=False, index=True)
    administrative_area = Column(String, nullable=True, index=True)  # LGA / district e.g., Ikeja, Eti-Osa, Surulere
    city = Column(String, default="Lagos", nullable=False, index=True)
    state = Column(String, default="Lagos", nullable=False)
    stop_type = Column(String, default="stop", nullable=False)  # terminal, hub, stop, junction
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)
    geom = Column(GeoPoint(), nullable=False)
    status = Column(String, default="active", nullable=False, index=True)

    # Provenance & Verification
    source_id = Column(String, ForeignKey("data_sources.id"), nullable=True)
    import_method = Column(String, default="manual", nullable=False)
    imported_at = Column(DateTime(timezone=True), server_default=func.now())
    last_verified_at = Column(DateTime(timezone=True), nullable=True)
    verification_status = Column(String, default="unverified", nullable=False, index=True)
    confidence_score = Column(Float, default=0.5, nullable=False)

    aliases = relationship("BusStopAlias", back_populates="bus_stop", cascade="all, delete-orphan")
    source = relationship("DataSource")


class Route(Base):
    __tablename__ = "routes"

    code = Column(String, unique=True, nullable=True, index=True)
    name = Column(String, nullable=False, index=True)
    transport_type = Column(String, nullable=False, index=True)  # danfo, brt, keke, walk, ferry, bus
    operator_id = Column(String, ForeignKey("transport_operators.id"), nullable=True)
    transport_mode_id = Column(String, ForeignKey("transport_modes.id"), nullable=True)
    service_calendar_id = Column(String, ForeignKey("service_calendars.id"), nullable=True)
    city = Column(String, default="Lagos", nullable=False, index=True)
    corridor_name = Column(String, nullable=True)
    direction = Column(String, nullable=True)
    status = Column(String, default="active", nullable=False, index=True)
    operating_hours_start = Column(String, nullable=True)  # e.g., "05:30"
    operating_hours_end = Column(String, nullable=True)    # e.g., "22:30"
    frequency_minutes = Column(Integer, nullable=True)     # e.g., 10
    calendar_id = Column(String, nullable=True, default="daily")  # e.g., weekday, weekend, daily

    # Provenance & Verification
    source_id = Column(String, ForeignKey("data_sources.id"), nullable=True)
    import_method = Column(String, default="manual", nullable=False)
    imported_at = Column(DateTime(timezone=True), server_default=func.now())
    last_verified_at = Column(DateTime(timezone=True), nullable=True)
    verification_status = Column(String, default="unverified", nullable=False, index=True)
    confidence_score = Column(Float, default=0.5, nullable=False)

    operator = relationship("TransportOperator")
    transport_mode = relationship("TransportMode")
    service_calendar = relationship("ServiceCalendar")
    source = relationship("DataSource")
    route_stops = relationship("RouteStop", back_populates="route", cascade="all, delete-orphan", order_by="RouteStop.stop_sequence")


class RouteStop(Base):
    __tablename__ = "route_stops"

    route_id = Column(String, ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    bus_stop_id = Column(String, ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False, index=True)
    stop_sequence = Column(Integer, nullable=False)
    pickup_allowed = Column(Boolean, default=True, nullable=False)
    dropoff_allowed = Column(Boolean, default=True, nullable=False)
    avg_dwell_seconds = Column(Integer, default=30, nullable=False)

    route = relationship("Route", back_populates="route_stops")
    bus_stop = relationship("BusStop")


class Edge(Base):
    """
    Canonical directed transit connection between two stops on a route or transfer link.
    base_duration is stored in seconds; distance_meters in meters; base_cost in NGN.
    """
    __tablename__ = "edges"

    origin_stop_id = Column(String, ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False, index=True)
    dest_stop_id = Column(String, ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False, index=True)
    route_id = Column(String, ForeignKey("routes.id", ondelete="SET NULL"), nullable=True, index=True)

    transport_type = Column(String, nullable=False, index=True)  # brt, danfo, keke, walk, ferry, bus
    distance_meters = Column(Float, default=0.0, nullable=False)
    base_duration = Column(Float, nullable=False)  # in seconds
    base_cost = Column(Float, nullable=True)       # in NGN
    fare_type = Column(String, default="model_estimate", nullable=False)  # verified, provider_estimate, model_estimate
    confidence_score = Column(Float, default=0.8, nullable=False)
    status = Column(String, default="active", nullable=False, index=True)

    # Road-aligned geometry cache (optional; null means stop-to-stop corridor_direct)
    geometry_polyline = Column(Text, nullable=True)  # Precision-5 Google encoded polyline ([lat, lng])
    geometry_source = Column(String, nullable=True)  # corridor_direct, osm_road_approx, verified_transit_path

    # Provenance & Verification
    source_id = Column(String, ForeignKey("data_sources.id"), nullable=True)
    verification_status = Column(String, default="unverified", nullable=False)
    last_verified_at = Column(DateTime(timezone=True), nullable=True)

    origin_stop = relationship("BusStop", foreign_keys=[origin_stop_id])
    dest_stop = relationship("BusStop", foreign_keys=[dest_stop_id])
    route = relationship("Route")
    source = relationship("DataSource")


class FareRecord(Base):
    __tablename__ = "fare_records"

    route_id = Column(String, ForeignKey("routes.id", ondelete="CASCADE"), nullable=True, index=True)
    origin_stop_id = Column(String, ForeignKey("bus_stops.id"), nullable=True)
    dest_stop_id = Column(String, ForeignKey("bus_stops.id"), nullable=True)
    transport_type = Column(String, nullable=False)
    amount_ngn = Column(Float, nullable=False)
    min_amount_ngn = Column(Float, nullable=True)
    max_amount_ngn = Column(Float, nullable=True)
    currency = Column(String, default="NGN", nullable=False)
    fare_type = Column(String, default="model_estimate", nullable=False)  # verified, provider_estimate, model_estimate, user_confirmed
    source_id = Column(String, ForeignKey("data_sources.id"), nullable=True)
    effective_from = Column(DateTime(timezone=True), server_default=func.now())
    last_verified_at = Column(DateTime(timezone=True), nullable=True)


class FrequencyRecord(Base):
    __tablename__ = "frequency_records"

    route_id = Column(String, ForeignKey("routes.id", ondelete="CASCADE"), nullable=False, index=True)
    service_calendar_id = Column(String, ForeignKey("service_calendars.id"), nullable=True)
    start_time = Column(String, nullable=False)  # HH:MM
    end_time = Column(String, nullable=False)    # HH:MM
    headway_minutes = Column(Integer, nullable=False)
    is_peak = Column(Boolean, default=False, nullable=False)
    verification_status = Column(String, default="estimated", nullable=False)

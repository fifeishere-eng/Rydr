"""Initial Rydr canonical schema with PostGIS support

Revision ID: 0001_initial_rydr_schema
Revises:
Create Date: 2026-12-04 17:35:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa
from app.models.base import GeoPoint

revision: str = "0001_initial_rydr_schema"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _is_postgresql() -> bool:
    return op.get_bind().dialect.name == "postgresql"


def _geom_point_column_type():
    """Use native GeoAlchemy2 Geometry on PostgreSQL (spatial_index=False; explicit GiST below)."""
    if _is_postgresql():
        try:
            from geoalchemy2 import Geometry

            return Geometry(geometry_type="POINT", srid=4326, spatial_index=False)
        except ImportError:
            pass
    return GeoPoint()


def upgrade() -> None:
    if _is_postgresql():
        op.execute("CREATE EXTENSION IF NOT EXISTS postgis")

    # 1. Users & Preferences
    op.create_table(
        "users",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("firebase_uid", sa.String(), nullable=False),
        sa.Column("email", sa.String(), nullable=True),
        sa.Column("full_name", sa.String(), nullable=True),
        sa.Column("phone_number", sa.String(), nullable=True),
        sa.Column("is_guest", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("auth_provider", sa.String(), nullable=True),
        sa.Column("onboarding_completed", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("role", sa.String(), nullable=False, server_default="passenger"),
        sa.Column("status", sa.String(), nullable=False, server_default="active"),
    )
    op.create_index("ix_users_firebase_uid", "users", ["firebase_uid"], unique=True)
    op.create_index("ix_users_email", "users", ["email"], unique=True)
    op.create_index("ix_users_role", "users", ["role"])
    op.create_index("ix_users_status", "users", ["status"])

    op.create_table(
        "user_preferences",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("theme_mode", sa.String(), nullable=False, server_default="system"),
        sa.Column("voice_guidance_enabled", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("prefer_fastest", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("prefer_cheapest", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("minimize_walking", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("max_transfers", sa.Integer(), nullable=True),
        sa.Column("preferred_modes", sa.JSON(), nullable=True),
    )
    op.create_index("ix_user_preferences_user_id", "user_preferences", ["user_id"], unique=True)

    # 2. User Locations & Search History
    op.create_table(
        "saved_locations",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("address", sa.String(), nullable=False),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
    )
    op.create_index("ix_saved_locations_user_id", "saved_locations", ["user_id"])

    op.create_table(
        "recent_destinations",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("address", sa.String(), nullable=False),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("latitude", sa.Float(), nullable=False),
        sa.Column("longitude", sa.Float(), nullable=False),
        sa.Column("last_visited_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
    )
    op.create_index("ix_recent_destinations_user_id", "recent_destinations", ["user_id"])

    op.create_table(
        "search_history",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("query_text", sa.String(), nullable=False),
        sa.Column("selected_location_id", sa.String(), nullable=True),
        sa.Column("result_source", sa.String(), nullable=False),
        sa.Column("search_duration_ms", sa.Integer(), nullable=True),
    )
    op.create_index("ix_search_history_user_id", "search_history", ["user_id"])

    # 3. Data Provenance, Modes, Operators, Calendars
    op.create_table(
        "data_sources",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("source_type", sa.String(), nullable=False),
        sa.Column("license", sa.String(), nullable=True),
        sa.Column("attribution", sa.String(), nullable=True),
        sa.Column("access_method", sa.String(), nullable=True),
        sa.Column("url", sa.String(), nullable=True),
        sa.Column("coverage_area", sa.String(), nullable=False, server_default="Lagos State"),
        sa.Column("refresh_policy", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="active"),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_data_sources_code", "data_sources", ["code"], unique=True)

    op.create_table(
        "ingestion_jobs",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("data_source_id", sa.String(), sa.ForeignKey("data_sources.id"), nullable=True),
        sa.Column("source_name", sa.String(), nullable=False),
        sa.Column("import_method", sa.String(), nullable=False),
        sa.Column("status", sa.String(), nullable=False, server_default="pending"),
        sa.Column("records_received", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("records_imported", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("records_skipped", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("conflicts_detected", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("quality_score", sa.Float(), nullable=False, server_default="0"),
        sa.Column("error_summary", sa.Text(), nullable=True),
        sa.Column("report_payload", sa.JSON(), nullable=True),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_ingestion_jobs_data_source_id", "ingestion_jobs", ["data_source_id"])
    op.create_index("ix_ingestion_jobs_status", "ingestion_jobs", ["status"])

    op.create_table(
        "verification_records",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("entity_type", sa.String(), nullable=False),
        sa.Column("entity_id", sa.String(), nullable=False),
        sa.Column("verification_status", sa.String(), nullable=False),
        sa.Column("confidence_score", sa.Float(), nullable=False, server_default="0.5"),
        sa.Column("verified_by", sa.String(), nullable=True),
        sa.Column("verified_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("source_id", sa.String(), sa.ForeignKey("data_sources.id"), nullable=True),
    )
    op.create_index("ix_verification_records_entity", "verification_records", ["entity_type", "entity_id"])

    op.create_table(
        "transport_modes",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("default_speed_kmh", sa.Float(), nullable=False, server_default="15"),
        sa.Column("base_fare_ngn", sa.Float(), nullable=False, server_default="0"),
        sa.Column("per_km_fare_ngn", sa.Float(), nullable=False, server_default="20"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.create_index("ix_transport_modes_code", "transport_modes", ["code"], unique=True)

    op.create_table(
        "transport_operators",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("operator_type", sa.String(), nullable=False),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("website", sa.String(), nullable=True),
        sa.Column("verification_status", sa.String(), nullable=False, server_default="verified"),
    )
    op.create_index("ix_transport_operators_code", "transport_operators", ["code"], unique=True)
    op.create_index("ix_transport_operators_city", "transport_operators", ["city"])

    op.create_table(
        "service_calendars",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("monday", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("tuesday", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("wednesday", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("thursday", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("friday", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("saturday", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("sunday", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("start_date", sa.String(), nullable=True),
        sa.Column("end_date", sa.String(), nullable=True),
        sa.Column("exception_dates", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="active"),
    )
    op.create_index("ix_service_calendars_code", "service_calendars", ["code"], unique=True)
    op.create_index("ix_service_calendars_city", "service_calendars", ["city"])

    # 4. Transit Stops, Aliases, Routes, RouteStops, Edges, Fares, Frequencies
    op.create_table(
        "bus_stops",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("administrative_area", sa.String(), nullable=True),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("state", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("stop_type", sa.String(), nullable=False, server_default="stop"),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("geom", _geom_point_column_type(), nullable=False),
        sa.Column("status", sa.String(), nullable=False, server_default="active"),
        sa.Column("source_id", sa.String(), sa.ForeignKey("data_sources.id"), nullable=True),
        sa.Column("import_method", sa.String(), nullable=False, server_default="manual"),
        sa.Column("imported_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verification_status", sa.String(), nullable=False, server_default="unverified"),
        sa.Column("confidence_score", sa.Float(), nullable=False, server_default="0.5"),
    )
    op.create_index("ix_bus_stops_name", "bus_stops", ["name"])
    op.create_index("ix_bus_stops_city", "bus_stops", ["city"])
    op.create_index("ix_bus_stops_admin_area", "bus_stops", ["administrative_area"])
    op.create_index("ix_bus_stops_status", "bus_stops", ["status"])
    op.create_index("ix_bus_stops_verification_status", "bus_stops", ["verification_status"])
    if _is_postgresql():
        op.execute("CREATE INDEX IF NOT EXISTS idx_bus_stops_geom ON bus_stops USING GIST (geom)")

    op.create_table(
        "bus_stop_aliases",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("bus_stop_id", sa.String(), sa.ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False),
        sa.Column("alias", sa.String(), nullable=False),
        sa.Column("weight", sa.Float(), nullable=False, server_default="1.0"),
    )
    op.create_index("ix_bus_stop_aliases_bus_stop_id", "bus_stop_aliases", ["bus_stop_id"])
    op.create_index("ix_bus_stop_aliases_alias", "bus_stop_aliases", ["alias"])

    op.create_table(
        "routes",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code", sa.String(), nullable=True),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("transport_type", sa.String(), nullable=False),
        sa.Column("operator_id", sa.String(), sa.ForeignKey("transport_operators.id"), nullable=True),
        sa.Column("transport_mode_id", sa.String(), sa.ForeignKey("transport_modes.id"), nullable=True),
        sa.Column("service_calendar_id", sa.String(), sa.ForeignKey("service_calendars.id"), nullable=True),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("corridor_name", sa.String(), nullable=True),
        sa.Column("direction", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="active"),
        sa.Column("operating_hours_start", sa.String(), nullable=True),
        sa.Column("operating_hours_end", sa.String(), nullable=True),
        sa.Column("frequency_minutes", sa.Integer(), nullable=True),
        sa.Column("calendar_id", sa.String(), nullable=True, server_default="daily"),
        sa.Column("source_id", sa.String(), sa.ForeignKey("data_sources.id"), nullable=True),
        sa.Column("import_method", sa.String(), nullable=False, server_default="manual"),
        sa.Column("imported_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("verification_status", sa.String(), nullable=False, server_default="unverified"),
        sa.Column("confidence_score", sa.Float(), nullable=False, server_default="0.5"),
    )
    op.create_index("ix_routes_code", "routes", ["code"], unique=True)
    op.create_index("ix_routes_name", "routes", ["name"])
    op.create_index("ix_routes_transport_type", "routes", ["transport_type"])
    op.create_index("ix_routes_city", "routes", ["city"])
    op.create_index("ix_routes_status", "routes", ["status"])

    op.create_table(
        "route_stops",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("route_id", sa.String(), sa.ForeignKey("routes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("bus_stop_id", sa.String(), sa.ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False),
        sa.Column("stop_sequence", sa.Integer(), nullable=False),
        sa.Column("pickup_allowed", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("dropoff_allowed", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("avg_dwell_seconds", sa.Integer(), nullable=False, server_default="30"),
    )
    op.create_index("ix_route_stops_route_id", "route_stops", ["route_id"])
    op.create_index("ix_route_stops_bus_stop_id", "route_stops", ["bus_stop_id"])

    op.create_table(
        "edges",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("origin_stop_id", sa.String(), sa.ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False),
        sa.Column("dest_stop_id", sa.String(), sa.ForeignKey("bus_stops.id", ondelete="CASCADE"), nullable=False),
        sa.Column("route_id", sa.String(), sa.ForeignKey("routes.id", ondelete="SET NULL"), nullable=True),
        sa.Column("transport_type", sa.String(), nullable=False),
        sa.Column("distance_meters", sa.Float(), nullable=False, server_default="0"),
        sa.Column("base_duration", sa.Float(), nullable=False),
        sa.Column("base_cost", sa.Float(), nullable=True),
        sa.Column("fare_type", sa.String(), nullable=False, server_default="model_estimate"),
        sa.Column("confidence_score", sa.Float(), nullable=False, server_default="0.8"),
        sa.Column("status", sa.String(), nullable=False, server_default="active"),
        sa.Column("source_id", sa.String(), sa.ForeignKey("data_sources.id"), nullable=True),
        sa.Column("verification_status", sa.String(), nullable=False, server_default="unverified"),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_edges_origin_stop_id", "edges", ["origin_stop_id"])
    op.create_index("ix_edges_dest_stop_id", "edges", ["dest_stop_id"])
    op.create_index("ix_edges_route_id", "edges", ["route_id"])
    op.create_index("ix_edges_status", "edges", ["status"])

    op.create_table(
        "fare_records",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("route_id", sa.String(), sa.ForeignKey("routes.id", ondelete="CASCADE"), nullable=True),
        sa.Column("origin_stop_id", sa.String(), sa.ForeignKey("bus_stops.id"), nullable=True),
        sa.Column("dest_stop_id", sa.String(), sa.ForeignKey("bus_stops.id"), nullable=True),
        sa.Column("transport_type", sa.String(), nullable=False),
        sa.Column("amount_ngn", sa.Float(), nullable=False),
        sa.Column("min_amount_ngn", sa.Float(), nullable=True),
        sa.Column("max_amount_ngn", sa.Float(), nullable=True),
        sa.Column("currency", sa.String(), nullable=False, server_default="NGN"),
        sa.Column("fare_type", sa.String(), nullable=False, server_default="model_estimate"),
        sa.Column("source_id", sa.String(), sa.ForeignKey("data_sources.id"), nullable=True),
        sa.Column("effective_from", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("last_verified_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_fare_records_route_id", "fare_records", ["route_id"])

    op.create_table(
        "frequency_records",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("route_id", sa.String(), sa.ForeignKey("routes.id", ondelete="CASCADE"), nullable=False),
        sa.Column("service_calendar_id", sa.String(), sa.ForeignKey("service_calendars.id"), nullable=True),
        sa.Column("start_time", sa.String(), nullable=False),
        sa.Column("end_time", sa.String(), nullable=False),
        sa.Column("headway_minutes", sa.Integer(), nullable=False),
        sa.Column("is_peak", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("verification_status", sa.String(), nullable=False, server_default="estimated"),
    )
    op.create_index("ix_frequency_records_route_id", "frequency_records", ["route_id"])

    # 5. Graph Snapshots
    op.create_table(
        "graph_snapshots",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="Draft"),
        sa.Column("checksum", sa.String(), nullable=True),
        sa.Column("topology_version", sa.String(), nullable=True),
        sa.Column("temporal_version", sa.String(), nullable=True),
        sa.Column("source_transit_dataset", sa.String(), nullable=True),
        sa.Column("graph_statistics", sa.JSON(), nullable=True),
        sa.Column("serialized_artifact_path", sa.String(), nullable=True),
    )
    op.create_index("ix_graph_snapshots_status", "graph_snapshots", ["status"])

    # 6. Journeys, Steps & Expenses
    op.create_table(
        "journeys",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("user_id", sa.String(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("origin_address", sa.String(), nullable=False),
        sa.Column("destination_address", sa.String(), nullable=False),
        sa.Column("origin_lat", sa.Float(), nullable=True),
        sa.Column("origin_lng", sa.Float(), nullable=True),
        sa.Column("destination_lat", sa.Float(), nullable=True),
        sa.Column("destination_lng", sa.Float(), nullable=True),
        sa.Column("selected_route_id", sa.String(), nullable=True),
        sa.Column("estimated_duration_minutes", sa.Integer(), nullable=True),
        sa.Column("estimated_fare_ngn", sa.Float(), nullable=True),
        sa.Column("actual_fare_ngn", sa.Float(), nullable=True),
        sa.Column("graph_snapshot_version", sa.String(), nullable=True),
        sa.Column("trace_id", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="ACTIVE"),
        sa.Column("started_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_journeys_user_id", "journeys", ["user_id"])
    op.create_index("ix_journeys_status", "journeys", ["status"])
    op.create_index("ix_journeys_trace_id", "journeys", ["trace_id"])

    op.create_table(
        "journey_steps",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("journey_id", sa.String(), sa.ForeignKey("journeys.id", ondelete="CASCADE"), nullable=False),
        sa.Column("step_order", sa.Integer(), nullable=False),
        sa.Column("mode", sa.String(), nullable=False),
        sa.Column("start_name", sa.String(), nullable=False),
        sa.Column("end_name", sa.String(), nullable=False),
        sa.Column("start_lat", sa.Float(), nullable=True),
        sa.Column("start_lng", sa.Float(), nullable=True),
        sa.Column("end_lat", sa.Float(), nullable=True),
        sa.Column("end_lng", sa.Float(), nullable=True),
        sa.Column("duration_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("distance_meters", sa.Float(), nullable=False, server_default="0"),
        sa.Column("fare_estimate", sa.Float(), nullable=False, server_default="0"),
        sa.Column("fare_type", sa.String(), nullable=False, server_default="model_estimate"),
        sa.Column("instruction", sa.Text(), nullable=True),
        sa.Column("route_id", sa.String(), nullable=True),
        sa.Column("operator_name", sa.String(), nullable=True),
        sa.Column("status", sa.String(), nullable=False, server_default="pending"),
    )
    op.create_index("ix_journey_steps_journey_id", "journey_steps", ["journey_id"])

    op.create_table(
        "expenses",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("journey_id", sa.String(), sa.ForeignKey("journeys.id", ondelete="CASCADE"), nullable=False),
        sa.Column("amount", sa.Float(), nullable=False),
        sa.Column("currency", sa.String(), nullable=False, server_default="NGN"),
        sa.Column("description", sa.String(), nullable=True),
        sa.Column("fare_type", sa.String(), nullable=False, server_default="user_confirmed"),
    )
    op.create_index("ix_expenses_journey_id", "expenses", ["journey_id"])

    # 7. Telemetry, Incidents & Operational Settings
    op.create_table(
        "telemetry_records",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("schema_version", sa.String(), nullable=False),
        sa.Column("app_version", sa.String(), nullable=False),
        sa.Column("build_number", sa.String(), nullable=False),
        sa.Column("platform", sa.String(), nullable=False),
        sa.Column("device_model", sa.String(), nullable=True),
        sa.Column("os_version", sa.String(), nullable=True),
        sa.Column("trace_id", sa.String(), nullable=False),
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("event_type", sa.String(), nullable=False),
        sa.Column("event_timestamp", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ingested_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("payload", sa.JSON(), nullable=False),
    )
    op.create_index("ix_telemetry_records_trace_id", "telemetry_records", ["trace_id"])
    op.create_index("ix_telemetry_records_session_id", "telemetry_records", ["session_id"])
    op.create_index("ix_telemetry_records_event_type", "telemetry_records", ["event_type"])
    op.create_index("ix_telemetry_records_platform", "telemetry_records", ["platform"])

    op.create_table(
        "operational_incidents",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("code", sa.String(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("severity", sa.String(), nullable=False, server_default="Medium"),
        sa.Column("status", sa.String(), nullable=False, server_default="Active"),
        sa.Column("city", sa.String(), nullable=False, server_default="Lagos"),
        sa.Column("affected_route_ids", sa.JSON(), nullable=True),
        sa.Column("affected_stop_ids", sa.JSON(), nullable=True),
        sa.Column("latitude", sa.Float(), nullable=True),
        sa.Column("longitude", sa.Float(), nullable=True),
        sa.Column("reported_by", sa.String(), nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_operational_incidents_code", "operational_incidents", ["code"], unique=True)
    op.create_index("ix_operational_incidents_status", "operational_incidents", ["status"])
    op.create_index("ix_operational_incidents_severity", "operational_incidents", ["severity"])

    op.create_table(
        "operational_settings",
        sa.Column("id", sa.String(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("key", sa.String(), nullable=False),
        sa.Column("value", sa.JSON(), nullable=False),
        sa.Column("category", sa.String(), nullable=False, server_default="general"),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("updated_by", sa.String(), nullable=True),
    )
    op.create_index("ix_operational_settings_key", "operational_settings", ["key"], unique=True)


def downgrade() -> None:
    tables = [
        "operational_settings",
        "operational_incidents",
        "telemetry_records",
        "expenses",
        "journey_steps",
        "journeys",
        "graph_snapshots",
        "frequency_records",
        "fare_records",
        "edges",
        "route_stops",
        "routes",
        "bus_stop_aliases",
        "bus_stops",
        "service_calendars",
        "transport_operators",
        "transport_modes",
        "verification_records",
        "ingestion_jobs",
        "data_sources",
        "search_history",
        "recent_destinations",
        "saved_locations",
        "user_preferences",
        "users",
    ]
    for table_name in tables:
        op.drop_table(table_name)

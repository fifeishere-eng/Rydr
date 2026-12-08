import time
import logging
from datetime import datetime
from typing import Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.config import settings
from app.core.database import get_db
from app.core.security import get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.journey import (
    RouteGenerationRequest,
    RerouteRequest,
    RouteGenerationResponse,
    WalkingPathResponse,
    WalkingStep,
)
from app.services.pipeline.road_geometry import (
    ORS_ATTRIBUTION_TEXT,
    OSRM_FOOT_ATTRIBUTION_TEXT,
    ORSRoutingError,
    fetch_ors_walking_route,
    fetch_osrm_walking_route,
)
from app.services.routing.geometry import GEOMETRY_SOURCE_OSM_ROAD_APPROX, OSM_ATTRIBUTION_TEXT
from app.services.routing.graph_provider import get_graph_provider
from app.services.routing.generation import RouteGenerationEngine
from app.services.routing.scoring import RouteScoringEngine
from app.services.routing.builder import JourneyBuilder

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/routing", tags=["Routing"])


def _parse_departure_time(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def _ensure_graph_loaded(db: Session):
    provider = get_graph_provider()
    if not provider.has_graph():
        provider.load_active_graph(db)
    return provider


@router.post("/generate", response_model=BaseResponse[RouteGenerationResponse])
def generate_routes(
    request: RouteGenerationRequest,
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    start_time = time.time()
    provider = _ensure_graph_loaded(db)

    if not provider.has_graph():
        return BaseResponse(
            success=False,
            message="No active transit graph is loaded. An administrator must build and activate a graph snapshot.",
            data=RouteGenerationResponse(journeys=[], data_source="unavailable", graph_snapshot_version=None),
        )

    graph = provider.get_graph()
    dep_dt = _parse_departure_time(request.departure_time)

    generation_engine = RouteGenerationEngine(graph)
    candidate_paths = generation_engine.generate_candidates(
        origin_lat=request.origin_lat,
        origin_lng=request.origin_lng,
        origin_stop_id=request.origin_bus_stop_id,
        dest_stop_id=request.destination_id,
        dest_lat=request.destination_lat,
        dest_lng=request.destination_lng,
        departure_time=dep_dt,
        preferences=request.preferences,
        k=5,
    )

    if not candidate_paths:
        return BaseResponse(
            success=False,
            message="No public transit routes were found between these locations for the requested time.",
            data=RouteGenerationResponse(
                journeys=[],
                data_source="live_graph",
                graph_snapshot_version=provider.get_active_version(),
            ),
        )

    scoring_engine = RouteScoringEngine(generation_engine.working_graph)
    scored_paths = scoring_engine.score_and_rank_paths(candidate_paths, request.preferences)

    builder = JourneyBuilder(generation_engine.working_graph, snapshot_version=provider.get_active_version())
    journeys = builder.build_journeys(scored_paths, departure_time=dep_dt)

    duration_ms = (time.time() - start_time) * 1000
    logger.info("Generated %d journeys in %.2fms", len(journeys), duration_ms)

    return BaseResponse(
        success=True,
        message="Routes generated successfully",
        data=RouteGenerationResponse(
            journeys=journeys,
            data_source="live_graph",
            graph_snapshot_version=provider.get_active_version(),
        ),
    )


@router.post("/reroute", response_model=BaseResponse[RouteGenerationResponse])
def reroute_journey(
    request: RerouteRequest,
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    """
    Stateless rerouting endpoint.
    Accepts current GPS coordinates, target destination, and previous journey ID,
    and returns fresh alternative JourneyObjects from the active transit graph.
    """
    start_time = time.time()
    provider = _ensure_graph_loaded(db)

    if not provider.has_graph():
        return BaseResponse(
            success=False,
            message="No active transit graph is loaded for rerouting.",
            data=RouteGenerationResponse(journeys=[], data_source="unavailable", graph_snapshot_version=None),
        )

    graph = provider.get_graph()
    dep_dt = _parse_departure_time(request.departure_time)

    generation_engine = RouteGenerationEngine(graph)
    candidate_paths = generation_engine.generate_candidates(
        origin_lat=request.current_lat,
        origin_lng=request.current_lng,
        origin_stop_id=None,
        dest_stop_id=request.destination_id,
        dest_lat=request.destination_lat,
        dest_lng=request.destination_lng,
        departure_time=dep_dt,
        preferences=request.preferences,
        k=3,
    )

    if not candidate_paths:
        return BaseResponse(
            success=False,
            message="No alternative routes found from your current location.",
            data=RouteGenerationResponse(
                journeys=[],
                data_source="live_graph",
                graph_snapshot_version=provider.get_active_version(),
            ),
        )

    scoring_engine = RouteScoringEngine(generation_engine.working_graph)
    scored_paths = scoring_engine.score_and_rank_paths(candidate_paths, request.preferences)

    builder = JourneyBuilder(generation_engine.working_graph, snapshot_version=provider.get_active_version())
    journeys = builder.build_journeys(scored_paths, departure_time=dep_dt)

    duration_ms = (time.time() - start_time) * 1000
    logger.info(
        "Rerouted journey %s -> %d alternatives in %.2fms",
        request.previous_journey_id,
        len(journeys),
        duration_ms,
    )

    return BaseResponse(
        success=True,
        message="Reroute successful",
        data=RouteGenerationResponse(
            journeys=journeys,
            data_source="live_graph",
            graph_snapshot_version=provider.get_active_version(),
        ),
    )


@router.get("/walking-path", response_model=BaseResponse[WalkingPathResponse])
def get_walking_path(
    origin_lat: float = Query(..., ge=-90.0, le=90.0),
    origin_lng: float = Query(..., ge=-180.0, le=180.0),
    dest_lat: float = Query(..., ge=-90.0, le=90.0),
    dest_lng: float = Query(..., ge=-180.0, le=180.0),
    current_user: Optional[dict] = Depends(get_optional_current_user),
):
    """
    In-app pedestrian walking directions between passenger location and a boarding/destination point.
    Priority:
      1. HeiGIT OpenRouteService (`foot-walking`) when `OPENROUTESERVICE_API_KEY` is configured.
      2. Server-side FOSSGIS OSRM Foot (`OSRM_FOOT_BASE_URL`, rate-limited & cached) when
         `WALKING_ROUTING_PROVIDER` is `auto` or `osrm`.
      3. Honest `available=False` fallback when disabled or unreachable — never fabricates a straight line.
    """
    provider_mode = (settings.WALKING_ROUTING_PROVIDER or "auto").strip().lower()
    if provider_mode == "disabled":
        return BaseResponse(
            success=True,
            message="Pedestrian footpath routing is disabled in this environment.",
            data=WalkingPathResponse(
                available=False,
                geometry_source="unavailable",
                unavailable_reason="WALKING_ROUTING_PROVIDER is disabled.",
            ),
        )

    api_key = (settings.OPENROUTESERVICE_API_KEY or "").strip()
    route_data = None
    provider_used: Optional[str] = None
    provider_label: Optional[str] = None
    attribution: Optional[str] = None
    fallback_used = False
    primary_notice: Optional[str] = None
    last_error: Optional[str] = None

    # 1. Primary provider: HeiGIT OpenRouteService (`foot-walking`) whenever configured
    if provider_mode in ("auto", "ors"):
        if api_key:
            try:
                route_data = fetch_ors_walking_route(
                    origin_lat=origin_lat,
                    origin_lng=origin_lng,
                    dest_lat=dest_lat,
                    dest_lng=dest_lng,
                    api_key=api_key,
                    base_url=settings.OPENROUTESERVICE_BASE_URL,
                )
                if route_data:
                    provider_used = "openrouteservice_heigit"
                    provider_label = "OpenRouteService (HeiGIT)"
                    attribution = ORS_ATTRIBUTION_TEXT
                else:
                    primary_notice = "OpenRouteService returned no walkable pedestrian path."
            except ORSRoutingError as exc:
                primary_notice = exc.message
                last_error = exc.message
                logger.warning("ORS walking route unavailable (%s): %s", exc.error_kind, exc.message)
            except Exception as exc:
                primary_notice = f"OpenRouteService error ({exc.__class__.__name__})"
                last_error = primary_notice
                logger.warning("ORS walking route lookup failed: %s", exc.__class__.__name__)
        else:
            primary_notice = "OPENROUTESERVICE_API_KEY is not configured."

    # 2. Fallback provider: rate-limited, cached FOSSGIS OSRM Foot when ORS is unconfigured or unavailable
    if route_data is None and provider_mode in ("auto", "osrm"):
        try:
            route_data = fetch_osrm_walking_route(
                origin_lat=origin_lat,
                origin_lng=origin_lng,
                dest_lat=dest_lat,
                dest_lng=dest_lng,
                base_url=settings.OSRM_FOOT_BASE_URL,
            )
            if route_data:
                provider_used = "osrm_foot_osm"
                fallback_used = provider_mode == "auto"
                provider_label = "OSRM Foot (Fallback)" if fallback_used else "OSRM Foot (OSM)"
                attribution = OSRM_FOOT_ATTRIBUTION_TEXT
        except Exception as exc:
            last_error = f"OSRM foot error ({exc.__class__.__name__})"
            logger.warning("OSRM foot walking route lookup failed: %s", exc.__class__.__name__)

    if not route_data:
        reason = (
            last_error
            or primary_notice
            or "No walkable pedestrian path returned."
        )
        return BaseResponse(
            success=True,
            message="Pedestrian footpath directions are unavailable right now.",
            data=WalkingPathResponse(
                available=False,
                geometry_source="unavailable",
                primary_provider_notice=primary_notice,
                unavailable_reason=reason,
            ),
        )

    return BaseResponse(
        success=True,
        message="Walking directions computed successfully.",
        data=WalkingPathResponse(
            available=True,
            provider=provider_used,
            provider_label=provider_label,
            fallback_used=fallback_used,
            cached=bool(route_data.get("cached", False)),
            geometry_source=GEOMETRY_SOURCE_OSM_ROAD_APPROX,
            distance_meters=route_data["distance_meters"],
            duration_minutes=route_data["duration_minutes"],
            polyline=route_data["polyline"],
            coordinates=route_data["coordinates"],
            steps=[WalkingStep(**s) for s in route_data["steps"]],
            attribution=attribution or OSM_ATTRIBUTION_TEXT,
            primary_provider_notice=primary_notice if fallback_used else None,
        ),
    )

import time
import logging
from datetime import datetime, timedelta, timezone
from typing import Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.config import settings
from app.core.database import get_db
from app.core.exceptions import BusRideException
from app.core.security import get_optional_current_user
from app.schemas.response import BaseResponse
from app.services.service_area import (
    STATUS_INVALID_COORDINATES,
    STATUS_OUTSIDE_SERVICE_AREA,
    validate_service_area_point,
)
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


LAGOS_TZ = timezone(timedelta(hours=1))


def _parse_departure_time(raw: Optional[str]) -> Optional[datetime]:
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if parsed.tzinfo is not None:
            return parsed.astimezone(LAGOS_TZ)
        return parsed
    except ValueError:
        return None


def _ensure_graph_loaded(db: Session):
    provider = get_graph_provider()
    if not provider.has_graph():
        provider.load_active_graph(db)
    return provider


def _validate_routing_service_area(
    *,
    origin_lat: float,
    origin_lng: float,
    dest_lat: Optional[float],
    dest_lng: Optional[float],
    origin_label: Optional[str] = None,
    dest_label: Optional[str] = None,
) -> Optional[BaseResponse[RouteGenerationResponse]]:
    """
    Validates origin and destination coordinates through Rydr's shared Lagos State Admin-1
    validator before route generation. Raises HTTP 422 for invalid/NaN/Inf coordinates and
    returns a structured `outside_service_area` empty response when either endpoint is
    outside Lagos State.
    """
    orig_check = validate_service_area_point(origin_lat, origin_lng)
    if orig_check.status == STATUS_INVALID_COORDINATES:
        raise BusRideException(
            orig_check.message,
            status_code=422,
            details={**orig_check.to_dict(), "endpoint": "origin"},
        )

    if (dest_lat is None) != (dest_lng is None):
        raise BusRideException(
            "Both destination_lat and destination_lng must be provided together.",
            status_code=422,
            details={
                "status": STATUS_INVALID_COORDINATES,
                "code": STATUS_INVALID_COORDINATES,
                "endpoint": "destination",
            },
        )

    dest_check = None
    if dest_lat is not None and dest_lng is not None:
        dest_check = validate_service_area_point(dest_lat, dest_lng)
        if dest_check.status == STATUS_INVALID_COORDINATES:
            raise BusRideException(
                dest_check.message,
                status_code=422,
                details={**dest_check.to_dict(), "endpoint": "destination"},
            )

    orig_outside = orig_check.status == STATUS_OUTSIDE_SERVICE_AREA
    dest_outside = dest_check is not None and dest_check.status == STATUS_OUTSIDE_SERVICE_AREA
    if not orig_outside and not dest_outside:
        return None

    if orig_outside and dest_outside:
        outside_side = "both"
        msg = (
            "Both your starting location and destination are outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
        )
    elif orig_outside:
        outside_side = "origin"
        o_name = origin_label or "your starting location"
        msg = (
            f"Starting location ({o_name}) is outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
        )
    else:
        outside_side = "destination"
        d_name = dest_label or "your destination"
        msg = (
            f"Destination ({d_name}) is outside Lagos State. "
            "Rydr currently supports journeys within Lagos State only."
        )

    return BaseResponse(
        success=False,
        message=msg,
        data=RouteGenerationResponse(
            journeys=[],
            data_source="live_graph",
            graph_snapshot_version=None,
            empty_reason="outside_service_area",
            coverage_detail={
                "service_area_id": orig_check.service_area_id,
                "service_area_name": orig_check.service_area_name,
                "outside_side": outside_side,
                "origin_in_service_area": orig_check.in_service_area,
                "destination_in_service_area": dest_check.in_service_area if dest_check else True,
                "origin_distance_to_boundary_meters": orig_check.distance_to_boundary_meters,
                "destination_distance_to_boundary_meters": (
                    dest_check.distance_to_boundary_meters if dest_check else None
                ),
            },
        ),
    )


@router.post("/generate", response_model=BaseResponse[RouteGenerationResponse])
def generate_routes(
    request: RouteGenerationRequest,
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    start_time = time.time()
    outside_resp = _validate_routing_service_area(
        origin_lat=request.origin_lat,
        origin_lng=request.origin_lng,
        dest_lat=request.destination_lat,
        dest_lng=request.destination_lng,
        origin_label=request.origin_name,
        dest_label=request.destination_name,
    )
    if outside_resp is not None:
        return outside_resp

    provider = _ensure_graph_loaded(db)

    if not provider.has_graph():
        return BaseResponse(
            success=False,
            message="No active transit graph is loaded. An administrator must build and activate a graph snapshot.",
            data=RouteGenerationResponse(
                journeys=[],
                data_source="unavailable",
                graph_snapshot_version=None,
                empty_reason="graph_unavailable",
            ),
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
        origin_name=request.origin_name,
        destination_name=request.destination_name,
    )

    if not candidate_paths:
        empty_reason = generation_engine.last_empty_reason or "no_connecting_route"
        window_hint = generation_engine.last_service_window_hint
        coverage = generation_engine.last_coverage_detail
        data_source = "unavailable" if empty_reason == "graph_unavailable" else "live_graph"
        if empty_reason == "graph_unavailable":
            msg = "Transit routing data is temporarily unavailable. Please try again shortly."
        elif empty_reason == "transit_data_unverified":
            msg = (
                "Transit data for this corridor is currently unverified or under review, "
                "so Rydr cannot safely recommend a route here yet."
            )
        elif empty_reason == "no_scheduled_service":
            window_note = f" (typical corridor hours: {window_hint})" if window_hint else ""
            msg = (
                f"No scheduled public transit services are operating between these stops at the requested departure time{window_note}. "
                "Try choosing an earlier or daytime departure."
            )
        elif empty_reason == "no_nearby_transit_stop":
            missing_side = (coverage or {}).get("missing_side")
            dest_label = request.destination_name or "your destination"
            orig_label = request.origin_name or "your starting location"
            if missing_side == "destination":
                nearest_name = (coverage or {}).get("destination_nearest_stop")
                nearest_dist = (coverage or {}).get("destination_nearest_distance_meters")
                extra = (
                    f" Nearest covered stop is {nearest_name} ({nearest_dist / 1000.0:.1f} km away)."
                    if nearest_name and nearest_dist
                    else ""
                )
                msg = (
                    f"We found {dest_label}, but there isn't a supported nearby transit stop in Rydr's Lagos network yet.{extra}"
                )
            elif missing_side == "origin":
                nearest_name = (coverage or {}).get("origin_nearest_stop")
                nearest_dist = (coverage or {}).get("origin_nearest_distance_meters")
                extra = (
                    f" Nearest covered stop is {nearest_name} ({nearest_dist / 1000.0:.1f} km away)."
                    if nearest_name and nearest_dist
                    else ""
                )
                msg = (
                    f"We couldn't find a supported boarding stop near {orig_label}.{extra}"
                )
            else:
                msg = (
                    "We found both locations, but neither is close enough to a supported boarding or alighting stop in Rydr's current Lagos network."
                )
        else:
            msg = "No connecting public transit route currently exists between these selected locations."
        return BaseResponse(
            success=False,
            message=msg,
            data=RouteGenerationResponse(
                journeys=[],
                data_source=data_source,
                graph_snapshot_version=provider.get_active_version() if data_source == "live_graph" else None,
                empty_reason=empty_reason,
                service_window_hint=window_hint,
                next_service_departure_time=generation_engine.last_next_service_departure_time,
                coverage_detail=coverage,
            ),
        )

    scoring_engine = RouteScoringEngine(generation_engine.working_graph)
    scored_paths = scoring_engine.score_and_rank_paths(candidate_paths, request.preferences)

    builder = JourneyBuilder(generation_engine.working_graph, snapshot_version=provider.get_active_version())
    journeys = builder.build_journeys(scored_paths, departure_time=dep_dt)

    if not journeys:
        return BaseResponse(
            success=False,
            message="No connecting public transit route meets your selected travel constraints.",
            data=RouteGenerationResponse(
                journeys=[],
                data_source="live_graph",
                graph_snapshot_version=provider.get_active_version(),
                empty_reason="no_connecting_route",
            ),
        )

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
    outside_resp = _validate_routing_service_area(
        origin_lat=request.current_lat,
        origin_lng=request.current_lng,
        dest_lat=request.destination_lat,
        dest_lng=request.destination_lng,
        origin_label="your current location",
        dest_label=request.destination_name,
    )
    if outside_resp is not None:
        return outside_resp

    provider = _ensure_graph_loaded(db)

    if not provider.has_graph():
        return BaseResponse(
            success=False,
            message="No active transit graph is loaded for rerouting.",
            data=RouteGenerationResponse(
                journeys=[],
                data_source="unavailable",
                graph_snapshot_version=None,
                empty_reason="graph_unavailable",
            ),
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
        origin_name="Your Current Location",
        destination_name=request.destination_name,
    )

    if not candidate_paths:
        empty_reason = generation_engine.last_empty_reason or "no_connecting_route"
        window_hint = generation_engine.last_service_window_hint
        coverage = generation_engine.last_coverage_detail
        data_source = "unavailable" if empty_reason == "graph_unavailable" else "live_graph"
        if empty_reason == "graph_unavailable":
            msg = "Transit routing data is temporarily unavailable for rerouting."
        elif empty_reason == "transit_data_unverified":
            msg = "Transit data along this reroute corridor is currently unverified or under review."
        elif empty_reason == "no_scheduled_service":
            msg = "No scheduled transit services are operating from your current location at this time."
        elif empty_reason == "no_nearby_transit_stop":
            msg = "No supported boarding or alighting stop is close enough to reroute from your current position."
        else:
            msg = "No alternative connecting routes were found from your current location."
        return BaseResponse(
            success=False,
            message=msg,
            data=RouteGenerationResponse(
                journeys=[],
                data_source=data_source,
                graph_snapshot_version=provider.get_active_version() if data_source == "live_graph" else None,
                empty_reason=empty_reason,
                service_window_hint=window_hint,
                next_service_departure_time=generation_engine.last_next_service_departure_time,
                coverage_detail=coverage,
            ),
        )

    scoring_engine = RouteScoringEngine(generation_engine.working_graph)
    scored_paths = scoring_engine.score_and_rank_paths(candidate_paths, request.preferences)

    builder = JourneyBuilder(generation_engine.working_graph, snapshot_version=provider.get_active_version())
    journeys = builder.build_journeys(scored_paths, departure_time=dep_dt)

    if not journeys:
        return BaseResponse(
            success=False,
            message="No alternative connecting routes meet your selected travel constraints.",
            data=RouteGenerationResponse(
                journeys=[],
                data_source="live_graph",
                graph_snapshot_version=provider.get_active_version(),
                empty_reason="no_connecting_route",
            ),
        )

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
    origin_lat: float = Query(...),
    origin_lng: float = Query(...),
    dest_lat: float = Query(...),
    dest_lng: float = Query(...),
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
    orig_check = validate_service_area_point(origin_lat, origin_lng)
    if orig_check.status == STATUS_INVALID_COORDINATES:
        raise BusRideException(
            orig_check.message,
            status_code=422,
            details={**orig_check.to_dict(), "endpoint": "origin"},
        )
    dest_check = validate_service_area_point(dest_lat, dest_lng)
    if dest_check.status == STATUS_INVALID_COORDINATES:
        raise BusRideException(
            dest_check.message,
            status_code=422,
            details={**dest_check.to_dict(), "endpoint": "destination"},
        )
    if not orig_check.in_service_area or not dest_check.in_service_area:
        return BaseResponse(
            success=True,
            message="Walking directions are only available within Lagos State.",
            data=WalkingPathResponse(
                available=False,
                geometry_source="unavailable",
                unavailable_reason=(
                    "outside_service_area: Rydr currently supports walking directions within Lagos State only."
                ),
            ),
        )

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

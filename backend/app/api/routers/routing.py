import time
import logging
from datetime import datetime
from typing import Optional
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.journey import RouteGenerationRequest, RerouteRequest, RouteGenerationResponse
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

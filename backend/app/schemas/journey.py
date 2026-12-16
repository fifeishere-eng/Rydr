from pydantic import BaseModel, Field
from typing import List, Optional, Dict, Any


class RoutingPreferences(BaseModel):
    minimize_walking: bool = False
    prefer_cheapest: bool = False
    prefer_fastest: bool = True
    max_transfers: Optional[int] = Field(default=None, ge=0, le=10)
    # Optional per-request walking policy overrides (meters)
    max_direct_walk_meters: Optional[float] = Field(default=None, ge=0.0, le=5000.0)
    max_access_walk_meters: Optional[float] = Field(default=None, ge=100.0, le=5000.0)
    max_transfer_walk_meters: Optional[float] = Field(default=None, ge=0.0, le=3000.0)
    max_egress_walk_meters: Optional[float] = Field(default=None, ge=100.0, le=5000.0)
    max_total_walk_meters: Optional[float] = Field(default=None, ge=100.0, le=8000.0)


class LegStop(BaseModel):
    id: Optional[str] = None
    name: str
    lat: float
    lng: float


class JourneyLeg(BaseModel):
    mode: str  # 'walk', 'danfo', 'brt', 'keke', 'bus', 'ferry', 'shuttle'
    start_name: str
    end_name: str
    start_lat: float
    start_lng: float
    end_lat: float
    end_lng: float
    departure_time: str
    arrival_time: str
    duration_minutes: int
    distance_meters: int
    polyline: Optional[str] = None
    coordinates: List[List[float]] = Field(default_factory=list)  # [[lat, lng], ...]
    stops: List[LegStop] = Field(default_factory=list)
    geometry_source: str = "corridor_direct"  # corridor_direct, osm_road_approx, verified_transit_path, mixed
    route_id: Optional[str] = None
    route_name: Optional[str] = None
    operator: Optional[str] = None
    wait_time_minutes: int = 0
    fare_estimate: float = 0.0
    fare_type: str = "model_estimate"  # verified, provider_estimate, model_estimate, user_confirmed
    duration_type: str = "model_estimate"
    instruction: Optional[str] = None
    verification_status: str = "estimated"  # verified | provider_supplied | estimated | community_submitted | unverified
    interchange_hub: Optional[Dict[str, Any]] = None
    transfer_tip: Optional[str] = None


class Metric(BaseModel):
    type: str
    value: str
    label: str


class Badge(BaseModel):
    label: str
    color: str


class TimelineItem(BaseModel):
    mode: str
    duration_minutes: int


class JourneyObject(BaseModel):
    id: str
    summary: str
    origin_name: Optional[str] = None
    destination_name: Optional[str] = None
    transport_modes: List[str] = Field(default_factory=list)
    departure_time: str
    arrival_time: str
    metrics: List[Metric]
    badges: List[Badge]
    timeline: List[TimelineItem]
    legs: List[JourneyLeg]
    metadata: Optional[Dict[str, Any]] = None

    # Internal Domain Fields
    total_duration_minutes: int
    total_walking_meters: int
    total_fare: float
    fare_type: str = "model_estimate"  # verified, provider_estimate, model_estimate, mixed
    duration_type: str = "model_estimate"
    verification_status: str = "estimated"  # verified, provider_supplied, estimated, community_submitted, unverified, mixed
    number_of_transfers: int
    confidence_score: float
    explanation: str
    provenance: Optional[Dict[str, Any]] = None

    # Invalidation metadata
    generated_at: str
    expires_at: str
    graph_snapshot_version: str
    routing_algorithm_version: str

    class Config:
        from_attributes = True


class RouteGenerationRequest(BaseModel):
    origin_lat: float = Field(..., ge=-90.0, le=90.0)
    origin_lng: float = Field(..., ge=-180.0, le=180.0)
    origin_type: str = "Custom"
    origin_name: Optional[str] = None
    origin_bus_stop_id: Optional[str] = None
    destination_id: Optional[str] = None
    destination_name: Optional[str] = None
    destination_lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    destination_lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    departure_time: Optional[str] = None  # ISO format, defaults to "Leave Now"
    preferences: RoutingPreferences = Field(default_factory=RoutingPreferences)


class RerouteRequest(BaseModel):
    current_lat: float = Field(..., ge=-90.0, le=90.0)
    current_lng: float = Field(..., ge=-180.0, le=180.0)
    destination_id: Optional[str] = None
    destination_name: Optional[str] = None
    destination_lat: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    destination_lng: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    previous_journey_id: str = Field(..., min_length=1)
    departure_time: Optional[str] = None
    preferences: RoutingPreferences = Field(default_factory=RoutingPreferences)


class RouteGenerationResponse(BaseModel):
    journeys: List[JourneyObject]
    data_source: str = "live_graph"
    graph_snapshot_version: Optional[str] = None
    empty_reason: Optional[str] = None  # outside_service_area | no_scheduled_service | no_nearby_transit_stop | no_connecting_route | graph_unavailable | transit_data_unverified
    service_window_hint: Optional[str] = None
    next_service_departure_time: Optional[str] = None
    coverage_detail: Optional[Dict[str, Any]] = None


class WalkingStep(BaseModel):
    instruction: str
    distance_meters: int
    duration_seconds: int
    lat: Optional[float] = None
    lng: Optional[float] = None
    street_name: Optional[str] = None
    maneuver_type: Optional[str] = None


class WalkingPathResponse(BaseModel):
    available: bool
    provider: Optional[str] = None
    provider_label: Optional[str] = None
    fallback_used: bool = False
    cached: bool = False
    geometry_source: str = "unavailable"  # osm_road_approx | unavailable
    distance_meters: Optional[int] = None
    duration_minutes: Optional[int] = None
    polyline: Optional[str] = None
    coordinates: List[List[float]] = Field(default_factory=list)
    steps: List[WalkingStep] = Field(default_factory=list)
    attribution: Optional[str] = None
    primary_provider_notice: Optional[str] = None
    unavailable_reason: Optional[str] = None

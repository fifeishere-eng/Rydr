from datetime import datetime
from typing import List, Optional
from pydantic import BaseModel, Field


class AddressComponents(BaseModel):
    housenumber: Optional[str] = None
    street: Optional[str] = None
    neighbourhood: Optional[str] = None
    district: Optional[str] = None
    city: Optional[str] = None
    lga: Optional[str] = None
    state: Optional[str] = None
    country: Optional[str] = None


class SearchResult(BaseModel):
    id: str
    name: str
    type: str  # Human-readable category label for backward compatibility (e.g., 'Address', 'Bus stop', 'Bus terminal')
    latitude: float
    longitude: float
    relevance_score: float = 0.0

    # Universal location & address metadata (additive, backward-compatible)
    subtitle: Optional[str] = None
    category: str = "place"  # entrance | address | street | neighbourhood | landmark | place | bus_stop | bus_terminal | saved | manual_pin
    category_label: str = "Place"
    precision: str = "area_centroid"  # entrance | building | street | neighbourhood | area_centroid | bus_stop | manual_pin
    precision_note: Optional[str] = None
    is_exact: bool = False
    confidence: str = "medium"  # high | medium | low
    needs_pin_confirmation: bool = False
    spelling_corrected: bool = False
    provider: str = "rydr_transit"  # rydr_transit | photon_osm | openrouteservice_pelias | nominatim_osm | user_saved | map_pin
    provider_id: Optional[str] = None
    attribution: Optional[str] = None
    address_components: Optional[AddressComponents] = None
    is_transit_stop: bool = False
    bus_stop_id: Optional[str] = None
    service_area_status: str = "valid"  # valid | outside_service_area | invalid_coordinates


class SearchHistoryRequest(BaseModel):
    query_text: str
    selected_location_id: Optional[str] = None
    result_source: str
    search_duration_ms: Optional[int] = None


class SearchHistoryResponse(BaseModel):
    id: str
    query_text: str
    selected_location_id: Optional[str] = None
    result_source: str
    created_at: datetime

    class Config:
        from_attributes = True


class SearchResponse(BaseModel):
    suggestions: List[SearchResult]
    saved_locations: List[SearchResult] = Field(default_factory=list)
    recent_searches: List[SearchResult] = Field(default_factory=list)
    provider: str = "photon_osm"
    provider_status: str = "ok"  # ok | local_only | unavailable | rate_limited | disabled
    provider_message: Optional[str] = None
    resolution_note: Optional[str] = None
    matched_query: Optional[str] = None
    housenumber_requested: Optional[str] = None
    housenumber_matched: Optional[bool] = None
    spelling_corrected: Optional[bool] = None
    attribution: Optional[str] = None
    service_area_status: str = "valid"  # valid | outside_service_area | unresolved | invalid_coordinates
    service_area_message: Optional[str] = None
    service_area_id: str = "lagos_state_adm1"


class NearbyTransitStopOption(BaseModel):
    id: str
    name: str
    latitude: float
    longitude: float
    distance_meters: int
    walk_time_minutes: int
    is_terminal: bool = False
    has_transit_routes: bool = True
    modes: List[str] = Field(default_factory=list)


class ResolveAddressResponse(BaseModel):
    resolved: Optional[SearchResult] = None
    alternatives: List[SearchResult] = Field(default_factory=list)
    nearby_stops: List[NearbyTransitStopOption] = Field(default_factory=list)
    provider: str = "photon_osm"
    provider_status: str = "ok"
    provider_message: Optional[str] = None
    resolution_note: Optional[str] = None
    matched_query: Optional[str] = None
    housenumber_requested: Optional[str] = None
    housenumber_matched: Optional[bool] = None
    spelling_corrected: Optional[bool] = None
    attribution: Optional[str] = None
    service_area_status: str = "valid"  # valid | outside_service_area | unresolved | invalid_coordinates
    service_area_message: Optional[str] = None
    service_area_id: str = "lagos_state_adm1"


class ReverseGeocodeResponse(BaseModel):
    location: SearchResult
    provider: str = "photon_osm"
    provider_status: str = "ok"
    attribution: Optional[str] = None
    in_service_area: bool = True
    service_area_status: str = "valid"  # valid | outside_service_area | invalid_coordinates
    service_area_message: Optional[str] = None
    service_area_id: str = "lagos_state_adm1"

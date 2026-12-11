from pydantic import BaseModel, Field
from typing import List, Optional


class OriginObject(BaseModel):
    id: Optional[str] = None
    name: str
    latitude: float
    longitude: float
    type: str  # "Bus Stop", "Custom"
    accuracy_meters: float
    snapped: bool
    distance_to_bus_stop: Optional[float] = None
    bus_stop_id: Optional[str] = None
    confidence_score: float
    resolved_address: Optional[str] = None


class NearbyStopObject(BaseModel):
    id: str
    name: str
    stop_type: str = "stop"  # terminal | hub | stop | junction
    category: str = "bus_stop"  # bus_stop | bus_terminal
    category_label: str = "Bus stop"
    administrative_area: Optional[str] = None
    city: str = "Lagos"
    latitude: float
    longitude: float
    distance_meters: int
    walk_minutes: int
    modes: List[str] = Field(default_factory=list)
    route_count: int = 0
    connected_to_network: bool = False

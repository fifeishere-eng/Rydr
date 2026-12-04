from pydantic import BaseModel
from typing import Optional

class OriginObject(BaseModel):
    id: Optional[str] = None
    name: str
    latitude: float
    longitude: float
    type: str # "Bus Stop", "Custom"
    accuracy_meters: float
    snapped: bool
    distance_to_bus_stop: Optional[float] = None
    bus_stop_id: Optional[str] = None
    confidence_score: float
    resolved_address: Optional[str] = None

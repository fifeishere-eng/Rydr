from pydantic import BaseModel
from typing import List, Optional
from datetime import datetime

class LocationBase(BaseModel):
    address: str
    latitude: float
    longitude: float

class SavedLocationResponse(LocationBase):
    id: str
    name: str

    class Config:
        from_attributes = True

class RecentDestinationResponse(LocationBase):
    id: str
    last_visited_at: datetime

    class Config:
        from_attributes = True

class ActiveJourneySummary(BaseModel):
    id: str
    origin_address: str
    destination_address: str
    status: str
    started_at: datetime

    class Config:
        from_attributes = True

class DashboardSummaryResponse(BaseModel):
    active_journeys: List[ActiveJourneySummary]
    recent_destinations: List[RecentDestinationResponse]
    saved_locations: List[SavedLocationResponse]

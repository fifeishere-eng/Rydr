from pydantic import BaseModel, Field
from typing import List, Optional
from datetime import datetime


class LocationBase(BaseModel):
    address: str
    latitude: float = Field(..., ge=-90.0, le=90.0)
    longitude: float = Field(..., ge=-180.0, le=180.0)


class SavedLocationCreateRequest(LocationBase):
    name: str = Field(..., min_length=1, max_length=80)
    city: str = Field(default="Lagos", max_length=64)


class SavedLocationUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=80)
    address: Optional[str] = Field(default=None, min_length=1, max_length=255)
    latitude: Optional[float] = Field(default=None, ge=-90.0, le=90.0)
    longitude: Optional[float] = Field(default=None, ge=-180.0, le=180.0)
    city: Optional[str] = Field(default=None, max_length=64)


class SavedLocationResponse(LocationBase):
    id: str
    name: str
    city: str = "Lagos"

    class Config:
        from_attributes = True


class RecentDestinationCreateRequest(LocationBase):
    city: str = Field(default="Lagos", max_length=64)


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

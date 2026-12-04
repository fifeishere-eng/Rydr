from pydantic import BaseModel
from typing import List, Optional
from datetime import datetime

class SearchResult(BaseModel):
    id: str
    name: str
    type: str # e.g., 'Bus Stop', 'Landmark', 'Area', 'Address'
    latitude: float
    longitude: float
    relevance_score: float = 0.0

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
    saved_locations: List[SearchResult] = []
    recent_searches: List[SearchResult] = []

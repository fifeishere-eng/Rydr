from sqlalchemy import Column, String, Integer, ForeignKey, DateTime
from sqlalchemy.sql import func
from .base import Base

class SearchHistory(Base):
    __tablename__ = "search_history"
    
    user_id = Column(String, ForeignKey("users.id"), nullable=False, index=True)
    query_text = Column(String, nullable=False)
    selected_location_id = Column(String, nullable=True) # ID of the BusStop or Place selected
    result_source = Column(String, nullable=False) # e.g., 'Saved', 'Recent', 'Popular', 'Search Result'
    search_duration_ms = Column(Integer, nullable=True)
    created_at = Column(DateTime(timezone=True), server_default=func.now())

from sqlalchemy import Column, String, Float, ForeignKey, DateTime
from sqlalchemy.sql import func
from .base import Base


class SavedLocation(Base):
    __tablename__ = "saved_locations"

    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String, nullable=False)  # e.g., "Home", "Work", or Custom name
    address = Column(String, nullable=False)
    city = Column(String, default="Lagos", nullable=False)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)


class RecentDestination(Base):
    __tablename__ = "recent_destinations"

    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    address = Column(String, nullable=False)
    city = Column(String, default="Lagos", nullable=False)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)
    last_visited_at = Column(DateTime(timezone=True), server_default=func.now())

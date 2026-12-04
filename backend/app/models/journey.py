from sqlalchemy import Column, String, DateTime, ForeignKey, Float, Integer, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import func
from .base import Base


class Journey(Base):
    __tablename__ = "journeys"

    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    origin_address = Column(String, nullable=False)
    destination_address = Column(String, nullable=False)
    origin_lat = Column(Float, nullable=True)
    origin_lng = Column(Float, nullable=True)
    destination_lat = Column(Float, nullable=True)
    destination_lng = Column(Float, nullable=True)
    selected_route_id = Column(String, nullable=True)
    estimated_duration_minutes = Column(Integer, nullable=True)
    estimated_fare_ngn = Column(Float, nullable=True)
    actual_fare_ngn = Column(Float, nullable=True)
    graph_snapshot_version = Column(String, nullable=True)
    trace_id = Column(String, nullable=True, index=True)
    status = Column(String, default="ACTIVE", nullable=False, index=True)  # ACTIVE, COMPLETED, CANCELLED, ABANDONED
    started_at = Column(DateTime(timezone=True), server_default=func.now())
    completed_at = Column(DateTime(timezone=True), nullable=True)

    steps = relationship("JourneyStep", back_populates="journey", cascade="all, delete-orphan", order_by="JourneyStep.step_order")
    expenses = relationship("Expense", back_populates="journey", cascade="all, delete-orphan")


class JourneyStep(Base):
    __tablename__ = "journey_steps"

    journey_id = Column(String, ForeignKey("journeys.id", ondelete="CASCADE"), nullable=False, index=True)
    step_order = Column(Integer, nullable=False)
    mode = Column(String, nullable=False)  # walk, danfo, brt, keke, bus, ferry
    start_name = Column(String, nullable=False)
    end_name = Column(String, nullable=False)
    start_lat = Column(Float, nullable=True)
    start_lng = Column(Float, nullable=True)
    end_lat = Column(Float, nullable=True)
    end_lng = Column(Float, nullable=True)
    duration_minutes = Column(Integer, default=0, nullable=False)
    distance_meters = Column(Float, default=0.0, nullable=False)
    fare_estimate = Column(Float, default=0.0, nullable=False)
    fare_type = Column(String, default="model_estimate", nullable=False)
    instruction = Column(Text, nullable=True)
    route_id = Column(String, nullable=True)
    operator_name = Column(String, nullable=True)
    status = Column(String, default="pending", nullable=False)  # pending, active, completed, skipped

    journey = relationship("Journey", back_populates="steps")


class Expense(Base):
    __tablename__ = "expenses"

    journey_id = Column(String, ForeignKey("journeys.id", ondelete="CASCADE"), nullable=False, index=True)
    amount = Column(Float, nullable=False)
    currency = Column(String, default="NGN", nullable=False)
    description = Column(String, nullable=True)
    fare_type = Column(String, default="user_confirmed", nullable=False)

    journey = relationship("Journey", back_populates="expenses")

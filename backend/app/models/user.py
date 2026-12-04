from sqlalchemy import Column, String, Boolean, Integer, ForeignKey, JSON
from sqlalchemy.orm import relationship
from .base import Base


class User(Base):
    __tablename__ = "users"

    firebase_uid = Column(String, unique=True, index=True, nullable=False)
    email = Column(String, unique=True, index=True, nullable=True)
    full_name = Column(String, nullable=True)
    phone_number = Column(String, nullable=True)
    is_guest = Column(Boolean, default=False, nullable=False)
    auth_provider = Column(String, nullable=True)
    onboarding_completed = Column(Boolean, default=False, nullable=False)
    role = Column(String, default="passenger", nullable=False, index=True)
    status = Column(String, default="active", nullable=False, index=True)

    preferences = relationship(
        "UserPreference",
        back_populates="user",
        uselist=False,
        cascade="all, delete-orphan",
    )


class UserPreference(Base):
    __tablename__ = "user_preferences"

    user_id = Column(String, ForeignKey("users.id", ondelete="CASCADE"), unique=True, nullable=False, index=True)
    theme_mode = Column(String, default="system", nullable=False)  # light, dark, system
    voice_guidance_enabled = Column(Boolean, default=True, nullable=False)
    prefer_fastest = Column(Boolean, default=True, nullable=False)
    prefer_cheapest = Column(Boolean, default=False, nullable=False)
    minimize_walking = Column(Boolean, default=False, nullable=False)
    max_transfers = Column(Integer, nullable=True)
    preferred_modes = Column(JSON, nullable=True)  # e.g., ["brt", "danfo", "keke", "walk"]

    user = relationship("User", back_populates="preferences")

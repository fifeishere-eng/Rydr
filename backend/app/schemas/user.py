from pydantic import BaseModel, EmailStr
from typing import Optional
from datetime import datetime


class UserBase(BaseModel):
    email: Optional[EmailStr] = None
    full_name: Optional[str] = None
    auth_provider: Optional[str] = None


class UserCreate(UserBase):
    # Optional in incoming bodies; the API router strictly overrides from the verified Firebase token UID.
    firebase_uid: Optional[str] = None
    is_guest: bool = False


class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    email: Optional[EmailStr] = None
    onboarding_completed: Optional[bool] = None


class GuestUpgradeRequest(UserBase):
    # Optional in incoming bodies; the API router strictly overrides from the verified Firebase token UID.
    new_firebase_uid: Optional[str] = None
    old_guest_id: Optional[str] = None


class UserResponse(UserBase):
    id: str
    firebase_uid: str
    is_guest: bool
    onboarding_completed: bool
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True

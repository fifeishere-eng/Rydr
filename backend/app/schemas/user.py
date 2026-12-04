from pydantic import BaseModel, EmailStr
from typing import Optional
from datetime import datetime

class UserBase(BaseModel):
    email: Optional[EmailStr] = None
    full_name: Optional[str] = None
    auth_provider: Optional[str] = None

class UserCreate(UserBase):
    firebase_uid: str
    is_guest: bool = False

class UserUpdate(BaseModel):
    full_name: Optional[str] = None
    email: Optional[EmailStr] = None
    onboarding_completed: Optional[bool] = None

class GuestUpgradeRequest(UserBase):
    new_firebase_uid: str
    old_guest_id: str

class UserResponse(UserBase):
    id: str
    firebase_uid: str
    is_guest: bool
    onboarding_completed: bool
    created_at: datetime
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True

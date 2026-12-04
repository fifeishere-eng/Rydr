from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_current_user
from app.schemas.user import UserCreate, UserUpdate, UserResponse, GuestUpgradeRequest
from app.schemas.response import BaseResponse
from app.services.auth_service import AuthService
from app.models.user import User

router = APIRouter(prefix="/auth", tags=["Authentication"])

@router.post("/sync", response_model=BaseResponse[UserResponse])
def sync_user(user_in: UserCreate, db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    user = auth_service.sync_user(user_in)
    return BaseResponse(success=True, message="User synced successfully", data=user)

@router.post("/guest", response_model=BaseResponse[UserResponse])
def create_guest_session(db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    guest = auth_service.create_guest()
    return BaseResponse(success=True, message="Guest session created", data=guest)

@router.post("/upgrade", response_model=BaseResponse[UserResponse])
def upgrade_guest_account(upgrade_req: GuestUpgradeRequest, db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    
    new_user_data = UserCreate(
        firebase_uid=upgrade_req.new_firebase_uid,
        email=upgrade_req.email,
        full_name=upgrade_req.full_name,
        auth_provider=upgrade_req.auth_provider,
        is_guest=False
    )
    
    user = auth_service.upgrade_guest(upgrade_req.old_guest_id, new_user_data)
    return BaseResponse(success=True, message="Account upgraded successfully", data=user)

@router.get("/me", response_model=BaseResponse[UserResponse])
def get_me(current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return BaseResponse(success=True, message="Profile fetched", data=user)

@router.patch("/me", response_model=BaseResponse[UserResponse])
def update_me(update_data: UserUpdate, current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    
    updated_user = auth_service.update_profile(user, update_data)
    return BaseResponse(success=True, message="Profile updated", data=updated_user)

@router.delete("/me", response_model=BaseResponse[dict])
def delete_me(current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
        
    auth_service.delete_account(user)
    return BaseResponse(success=True, message="Account deleted successfully")

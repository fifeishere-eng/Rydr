from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_current_user
from app.schemas.user import UserCreate, UserUpdate, UserResponse, GuestUpgradeRequest
from app.schemas.response import BaseResponse
from app.services.auth_service import AuthService

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _extract_verified_provider(current_user: dict) -> Optional[str]:
    firebase_claims = current_user.get("firebase")
    if isinstance(firebase_claims, dict):
        provider = firebase_claims.get("sign_in_provider")
        if provider:
            return str(provider)
    return None


def _resolve_verified_email(current_user: dict, body_email: Optional[str]) -> Optional[str]:
    # When decoded directly from Firebase Admin ID token claims, trust token email first so callers cannot spoof it.
    is_real_firebase_claims = (
        "firebase" in current_user or "iss" in current_user or "email_verified" in current_user
    )
    if is_real_firebase_claims and current_user.get("email"):
        return str(current_user["email"])
    return body_email or current_user.get("email")


@router.post("/sync", response_model=BaseResponse[UserResponse])
def sync_user(
    user_in: UserCreate,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verified_uid = str(current_user["uid"])
    resolved_user = UserCreate(
        firebase_uid=verified_uid,
        email=_resolve_verified_email(current_user, user_in.email),
        full_name=user_in.full_name or current_user.get("name"),
        auth_provider=_extract_verified_provider(current_user) or user_in.auth_provider,
        is_guest=False,
    )
    auth_service = AuthService(db)
    user = auth_service.sync_user(
        resolved_user,
        email_verified=bool(current_user.get("email_verified", False)),
    )
    return BaseResponse(success=True, message="User synced successfully", data=user)


@router.post("/guest", response_model=BaseResponse[UserResponse])
def create_guest_session(db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    guest = auth_service.create_guest()
    return BaseResponse(success=True, message="Guest session created", data=guest)


@router.post("/upgrade", response_model=BaseResponse[UserResponse])
def upgrade_guest_account(
    upgrade_req: GuestUpgradeRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    verified_uid = str(current_user["uid"])
    new_user_data = UserCreate(
        firebase_uid=verified_uid,
        email=_resolve_verified_email(current_user, upgrade_req.email),
        full_name=upgrade_req.full_name or current_user.get("name"),
        auth_provider=_extract_verified_provider(current_user) or upgrade_req.auth_provider,
        is_guest=False,
    )

    auth_service = AuthService(db)
    user = auth_service.upgrade_guest(
        upgrade_req.old_guest_id,
        new_user_data,
        email_verified=bool(current_user.get("email_verified", False)),
    )
    return BaseResponse(success=True, message="Account upgraded successfully", data=user)


@router.get("/me", response_model=BaseResponse[UserResponse])
def get_me(current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return BaseResponse(success=True, message="Profile fetched", data=user)


@router.patch("/me", response_model=BaseResponse[UserResponse])
def update_me(
    update_data: UserUpdate,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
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

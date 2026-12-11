from typing import List
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_current_user
from app.schemas.response import BaseResponse
from app.schemas.dashboard import (
    DashboardSummaryResponse,
    RecentDestinationCreateRequest,
    RecentDestinationResponse,
    SavedLocationCreateRequest,
    SavedLocationResponse,
    SavedLocationUpdateRequest,
)
from app.services.dashboard_service import DashboardService
from app.services.auth_service import AuthService

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])


def _require_user_id(current_user: dict, db: Session) -> str:
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user.id


@router.get("/summary", response_model=BaseResponse[DashboardSummaryResponse])
def get_dashboard_summary(
    current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)
):
    user_id = _require_user_id(current_user, db)
    dashboard_service = DashboardService(db)
    summary = dashboard_service.get_summary(user_id)
    return BaseResponse(success=True, message="Dashboard summary fetched", data=summary)


@router.get("/saved-places", response_model=BaseResponse[List[SavedLocationResponse]])
def list_saved_places(
    current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)
):
    user_id = _require_user_id(current_user, db)
    service = DashboardService(db)
    return BaseResponse(
        success=True, message="Saved places fetched", data=service.list_saved_places(user_id)
    )


@router.post("/saved-places", response_model=BaseResponse[SavedLocationResponse])
def create_saved_place(
    payload: SavedLocationCreateRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = _require_user_id(current_user, db)
    service = DashboardService(db)
    created = service.create_saved_place(user_id, payload)
    return BaseResponse(success=True, message="Saved place stored", data=created)


@router.put("/saved-places/{place_id}", response_model=BaseResponse[SavedLocationResponse])
def update_saved_place(
    place_id: str,
    payload: SavedLocationUpdateRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = _require_user_id(current_user, db)
    service = DashboardService(db)
    updated = service.update_saved_place(user_id, place_id, payload)
    if not updated:
        raise HTTPException(status_code=404, detail="Saved place not found")
    return BaseResponse(success=True, message="Saved place updated", data=updated)


@router.delete("/saved-places/{place_id}", response_model=BaseResponse[bool])
def delete_saved_place(
    place_id: str,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = _require_user_id(current_user, db)
    service = DashboardService(db)
    deleted = service.delete_saved_place(user_id, place_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Saved place not found")
    return BaseResponse(success=True, message="Saved place removed", data=True)


@router.post("/recent-destinations", response_model=BaseResponse[RecentDestinationResponse])
def add_recent_destination(
    payload: RecentDestinationCreateRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = _require_user_id(current_user, db)
    service = DashboardService(db)
    recent = service.record_recent_destination(user_id, payload)
    return BaseResponse(success=True, message="Recent destination recorded", data=recent)

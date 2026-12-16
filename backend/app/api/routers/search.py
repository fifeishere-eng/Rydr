from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_current_user, get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.search import (
    ResolveAddressResponse,
    ReverseGeocodeResponse,
    SearchHistoryRequest,
    SearchResponse,
    SearchResult,
)
from app.services.search.pipeline import SearchPipeline
from app.services.auth_service import AuthService
from app.services.service_area import STATUS_INVALID_COORDINATES, validate_service_area_point
from typing import List, Optional

router = APIRouter(prefix="/search", tags=["Search"])


def _validate_optional_bias_coords(lat: Optional[float], lng: Optional[float]) -> None:
    if lat is None and lng is None:
        return
    if lat is None or lng is None:
        raise HTTPException(
            status_code=422,
            detail={
                "code": STATUS_INVALID_COORDINATES,
                "status": STATUS_INVALID_COORDINATES,
                "message": "Both latitude and longitude must be provided together.",
            },
        )
    check = validate_service_area_point(lat, lng)
    if check.status == STATUS_INVALID_COORDINATES:
        raise HTTPException(status_code=422, detail=check.to_dict())


def get_user_id(current_user: dict, db: Session) -> str:
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user.id


def get_optional_user_id(current_user: Optional[dict], db: Session) -> Optional[str]:
    if not current_user or not current_user.get("uid"):
        return None
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    return user.id if user else None


@router.get("", response_model=BaseResponse[SearchResponse])
def search_destinations(
    q: str = Query(..., description="The search query (address, street, landmark, neighbourhood, or bus stop)"),
    lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0, description="Optional latitude for local search bias"),
    lng: Optional[float] = Query(default=None, ge=-180.0, le=180.0, description="Optional longitude for local search bias"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    _validate_optional_bias_coords(lat, lng)
    user_id = get_optional_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    response = pipeline.execute(q, user_id, lat=lat, lng=lng)
    return BaseResponse(success=True, message="Search results fetched", data=response)


@router.get("/resolve", response_model=BaseResponse[ResolveAddressResponse])
def resolve_address(
    q: str = Query(..., description="Address, street, estate, landmark, or stop to resolve"),
    lat: Optional[float] = Query(default=None, ge=-90.0, le=90.0, description="Optional latitude for local search bias"),
    lng: Optional[float] = Query(default=None, ge=-180.0, le=180.0, description="Optional longitude for local search bias"),
    stop_limit: int = Query(default=5, ge=1, le=15),
    stop_radius_meters: float = Query(default=5000.0, ge=250.0, le=20000.0),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    _validate_optional_bias_coords(lat, lng)
    user_id = get_optional_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    response = pipeline.resolve_address(
        q,
        user_id=user_id,
        lat=lat,
        lng=lng,
        stop_limit=stop_limit,
        stop_radius_meters=stop_radius_meters,
    )
    return BaseResponse(success=True, message="Address resolved", data=response)


@router.get("/reverse", response_model=BaseResponse[ReverseGeocodeResponse])
def reverse_geocode_location(
    lat: float = Query(..., ge=-90.0, le=90.0, description="Latitude of the map pin"),
    lng: float = Query(..., ge=-180.0, le=180.0, description="Longitude of the map pin"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    check = validate_service_area_point(lat, lng)
    if check.status == STATUS_INVALID_COORDINATES:
        raise HTTPException(status_code=422, detail=check.to_dict())
    pipeline = SearchPipeline(db)
    result = pipeline.reverse_geocode(lat, lng)
    msg = (
        result.service_area_message
        if not result.in_service_area and result.service_area_message
        else "Location resolved"
    )
    return BaseResponse(success=True, message=msg, data=result)


@router.get("/popular", response_model=BaseResponse[List[SearchResult]])
def get_popular_destinations(db: Session = Depends(get_db)):
    pipeline = SearchPipeline(db)
    results = pipeline.get_popular_destinations()
    return BaseResponse(success=True, message="Popular destinations fetched", data=results)


@router.get("/history", response_model=BaseResponse[List[SearchResult]])
def get_search_history(
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = get_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    results = pipeline.get_search_history(user_id)
    return BaseResponse(success=True, message="Search history fetched", data=results)


@router.post("/history", response_model=BaseResponse[bool])
def save_search_history(
    request: SearchHistoryRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user_id = get_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    pipeline.save_search_history(
        user_id=user_id,
        query_text=request.query_text,
        location_id=request.selected_location_id,
        source=request.result_source,
        duration_ms=request.search_duration_ms,
    )
    return BaseResponse(success=True, message="Search history saved", data=True)

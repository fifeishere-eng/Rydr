from typing import List, Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.location import NearbyStopObject, OriginObject
from app.services.location_service import LocationService

router = APIRouter(prefix="/location", tags=["Location"])


@router.get("/resolve-origin", response_model=BaseResponse[OriginObject])
def resolve_origin(
    lat: float = Query(..., ge=-90.0, le=90.0, description="Latitude of the location"),
    lng: float = Query(..., ge=-180.0, le=180.0, description="Longitude of the location"),
    accuracy: float = Query(..., description="Accuracy of the location in meters"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    service = LocationService(db)
    origin_obj = service.resolve_origin(lat, lng, accuracy)

    return BaseResponse(
        success=True,
        message="Origin resolved successfully",
        data=origin_obj,
    )


@router.get("/nearby-stops", response_model=BaseResponse[List[NearbyStopObject]])
def get_nearby_stops(
    lat: float = Query(..., ge=-90.0, le=90.0, description="Passenger latitude"),
    lng: float = Query(..., ge=-180.0, le=180.0, description="Passenger longitude"),
    limit: int = Query(default=5, ge=1, le=12, description="Maximum stops to return"),
    radius_meters: float = Query(default=5000.0, ge=250.0, le=15000.0, description="Search radius in meters"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    service = LocationService(db)
    stops = service.get_nearby_stops(lat=lat, lng=lng, limit=limit, radius_meters=radius_meters)
    return BaseResponse(
        success=True,
        message="Nearby transit stops fetched",
        data=stops,
    )

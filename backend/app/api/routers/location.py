from typing import List, Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.exceptions import BusRideException
from app.core.security import get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.location import NearbyStopObject, OriginObject
from app.services.location_service import LocationService
from app.services.service_area import (
    STATUS_INVALID_COORDINATES,
    STATUS_OUTSIDE_SERVICE_AREA,
    validate_service_area_point,
)

router = APIRouter(prefix="/location", tags=["Location"])


@router.get("/resolve-origin", response_model=BaseResponse[OriginObject])
def resolve_origin(
    lat: float = Query(..., description="Latitude of the location"),
    lng: float = Query(..., description="Longitude of the location"),
    accuracy: float = Query(..., description="Accuracy of the location in meters"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    service = LocationService(db)
    origin_obj = service.resolve_origin(lat, lng, accuracy)

    return BaseResponse(
        success=True,
        message=(
            origin_obj.service_area_message
            if not origin_obj.in_service_area and origin_obj.service_area_message
            else "Origin resolved successfully"
        ),
        data=origin_obj,
    )


@router.get("/nearby-stops", response_model=BaseResponse[List[NearbyStopObject]])
def get_nearby_stops(
    lat: float = Query(..., description="Passenger latitude"),
    lng: float = Query(..., description="Passenger longitude"),
    limit: int = Query(default=5, ge=1, le=12, description="Maximum stops to return"),
    radius_meters: float = Query(default=5000.0, ge=250.0, le=15000.0, description="Search radius in meters"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db),
):
    validation = validate_service_area_point(lat, lng)
    if validation.status == STATUS_INVALID_COORDINATES:
        raise BusRideException(
            validation.message,
            status_code=422,
            details=validation.to_dict(),
        )
    if validation.status == STATUS_OUTSIDE_SERVICE_AREA:
        return BaseResponse(
            success=True,
            message=validation.message,
            data=[],
        )

    service = LocationService(db)
    stops = service.get_nearby_stops(lat=lat, lng=lng, limit=limit, radius_meters=radius_meters)
    return BaseResponse(
        success=True,
        message="Nearby transit stops fetched",
        data=stops,
    )

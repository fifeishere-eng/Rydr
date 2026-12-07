from typing import Optional
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.location import OriginObject
from app.services.location_service import LocationService

router = APIRouter(prefix="/location", tags=["Location"])

@router.get("/resolve-origin", response_model=BaseResponse[OriginObject])
def resolve_origin(
    lat: float = Query(..., description="Latitude of the location"),
    lng: float = Query(..., description="Longitude of the location"),
    accuracy: float = Query(..., description="Accuracy of the location in meters"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db)
):
    service = LocationService(db)
    origin_obj = service.resolve_origin(lat, lng, accuracy)
    
    return BaseResponse(
        success=True, 
        message="Origin resolved successfully", 
        data=origin_obj
    )

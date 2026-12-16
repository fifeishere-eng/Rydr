from datetime import datetime, timezone
from typing import List, Optional
from sqlalchemy.orm import Session
from app.models.location import SavedLocation, RecentDestination
from app.models.journey import Journey
from app.core.exceptions import BusRideException
from app.services.service_area import validate_service_area_point
from app.schemas.dashboard import (
    ActiveJourneySummary,
    DashboardSummaryResponse,
    RecentDestinationCreateRequest,
    RecentDestinationResponse,
    SavedLocationCreateRequest,
    SavedLocationResponse,
    SavedLocationUpdateRequest,
)


class DashboardService:
    def __init__(self, db: Session):
        self.db = db

    def get_summary(self, user_id: str) -> DashboardSummaryResponse:
        active_journeys = (
            self.db.query(Journey)
            .filter(Journey.user_id == user_id, Journey.status == "ACTIVE")
            .all()
        )

        recent_destinations = (
            self.db.query(RecentDestination)
            .filter(RecentDestination.user_id == user_id)
            .order_by(RecentDestination.last_visited_at.desc())
            .limit(8)
            .all()
        )

        saved_locations = (
            self.db.query(SavedLocation)
            .filter(SavedLocation.user_id == user_id)
            .order_by(SavedLocation.name.asc())
            .all()
        )

        return DashboardSummaryResponse(
            active_journeys=[ActiveJourneySummary.model_validate(j) for j in active_journeys],
            recent_destinations=[
                RecentDestinationResponse.model_validate(r) for r in recent_destinations
            ],
            saved_locations=[SavedLocationResponse.model_validate(s) for s in saved_locations],
        )

    def list_saved_places(self, user_id: str) -> List[SavedLocationResponse]:
        items = (
            self.db.query(SavedLocation)
            .filter(SavedLocation.user_id == user_id)
            .order_by(SavedLocation.name.asc())
            .all()
        )
        return [SavedLocationResponse.model_validate(s) for s in items]

    def create_saved_place(
        self, user_id: str, payload: SavedLocationCreateRequest
    ) -> SavedLocationResponse:
        validation = validate_service_area_point(payload.latitude, payload.longitude)
        if not validation.is_valid:
            raise BusRideException(
                validation.message,
                status_code=422,
                details=validation.to_dict(),
            )
        cleaned_name = payload.name.strip()
        cleaned_address = payload.address.strip()
        # Update existing slot if user saves the same standard label ("Home", "Work", "School")
        existing = (
            self.db.query(SavedLocation)
            .filter(
                SavedLocation.user_id == user_id,
                SavedLocation.name.ilike(cleaned_name),
            )
            .first()
        )
        if existing:
            existing.name = cleaned_name
            existing.address = cleaned_address
            existing.latitude = payload.latitude
            existing.longitude = payload.longitude
            existing.city = (payload.city or "Lagos").strip() or "Lagos"
            self.db.commit()
            self.db.refresh(existing)
            return SavedLocationResponse.model_validate(existing)

        record = SavedLocation(
            user_id=user_id,
            name=cleaned_name,
            address=cleaned_address,
            city=(payload.city or "Lagos").strip() or "Lagos",
            latitude=payload.latitude,
            longitude=payload.longitude,
        )
        self.db.add(record)
        self.db.commit()
        self.db.refresh(record)
        return SavedLocationResponse.model_validate(record)

    def update_saved_place(
        self, user_id: str, place_id: str, payload: SavedLocationUpdateRequest
    ) -> Optional[SavedLocationResponse]:
        record = (
            self.db.query(SavedLocation)
            .filter(SavedLocation.id == place_id, SavedLocation.user_id == user_id)
            .first()
        )
        if not record:
            return None

        if payload.name is not None:
            record.name = payload.name.strip()
        if payload.address is not None:
            record.address = payload.address.strip()
        if payload.latitude is not None or payload.longitude is not None:
            next_lat = payload.latitude if payload.latitude is not None else record.latitude
            next_lng = payload.longitude if payload.longitude is not None else record.longitude
            validation = validate_service_area_point(next_lat, next_lng)
            if not validation.is_valid:
                raise BusRideException(
                    validation.message,
                    status_code=422,
                    details=validation.to_dict(),
                )
        if payload.latitude is not None:
            record.latitude = payload.latitude
        if payload.longitude is not None:
            record.longitude = payload.longitude
        if payload.city is not None:
            record.city = payload.city.strip() or "Lagos"

        self.db.commit()
        self.db.refresh(record)
        return SavedLocationResponse.model_validate(record)

    def delete_saved_place(self, user_id: str, place_id: str) -> bool:
        record = (
            self.db.query(SavedLocation)
            .filter(SavedLocation.id == place_id, SavedLocation.user_id == user_id)
            .first()
        )
        if not record:
            return False
        self.db.delete(record)
        self.db.commit()
        return True

    def record_recent_destination(
        self, user_id: str, payload: RecentDestinationCreateRequest
    ) -> RecentDestinationResponse:
        validation = validate_service_area_point(payload.latitude, payload.longitude)
        if not validation.is_valid:
            raise BusRideException(
                validation.message,
                status_code=422,
                details=validation.to_dict(),
            )
        cleaned_address = payload.address.strip()
        existing = (
            self.db.query(RecentDestination)
            .filter(
                RecentDestination.user_id == user_id,
                RecentDestination.address == cleaned_address,
            )
            .first()
        )
        now = datetime.now(timezone.utc)
        if existing:
            existing.latitude = payload.latitude
            existing.longitude = payload.longitude
            existing.last_visited_at = now
            self.db.commit()
            self.db.refresh(existing)
            return RecentDestinationResponse.model_validate(existing)

        record = RecentDestination(
            user_id=user_id,
            address=cleaned_address,
            city=(payload.city or "Lagos").strip() or "Lagos",
            latitude=payload.latitude,
            longitude=payload.longitude,
            last_visited_at=now,
        )
        self.db.add(record)
        self.db.commit()
        self.db.refresh(record)
        return RecentDestinationResponse.model_validate(record)

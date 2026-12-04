from sqlalchemy.orm import Session
from app.models.location import SavedLocation, RecentDestination
from app.models.journey import Journey
from app.schemas.dashboard import DashboardSummaryResponse, ActiveJourneySummary, SavedLocationResponse, RecentDestinationResponse

class DashboardService:
    def __init__(self, db: Session):
        self.db = db

    def get_summary(self, user_id: str) -> DashboardSummaryResponse:
        # Fetch active journeys
        active_journeys = self.db.query(Journey).filter(
            Journey.user_id == user_id, 
            Journey.status == "ACTIVE"
        ).all()

        # Fetch recent destinations (limit to 5)
        recent_destinations = self.db.query(RecentDestination).filter(
            RecentDestination.user_id == user_id
        ).order_by(RecentDestination.last_visited_at.desc()).limit(5).all()

        # Fetch saved locations
        saved_locations = self.db.query(SavedLocation).filter(
            SavedLocation.user_id == user_id
        ).all()

        return DashboardSummaryResponse(
            active_journeys=[ActiveJourneySummary.model_validate(j) for j in active_journeys],
            recent_destinations=[RecentDestinationResponse.model_validate(r) for r in recent_destinations],
            saved_locations=[SavedLocationResponse.model_validate(s) for s in saved_locations]
        )

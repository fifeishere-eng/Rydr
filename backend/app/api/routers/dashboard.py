from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_current_user
from app.schemas.response import BaseResponse
from app.schemas.dashboard import DashboardSummaryResponse
from app.services.dashboard_service import DashboardService
from app.services.auth_service import AuthService

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])

@router.get("/summary", response_model=BaseResponse[DashboardSummaryResponse])
def get_dashboard_summary(current_user: dict = Depends(get_current_user), db: Session = Depends(get_db)):
    auth_service = AuthService(db)
    user = auth_service.get_user_by_firebase_uid(current_user["uid"])
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
        
    dashboard_service = DashboardService(db)
    summary = dashboard_service.get_summary(user.id)
    
    return BaseResponse(success=True, message="Dashboard summary fetched", data=summary)

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import get_current_user, get_optional_current_user
from app.schemas.response import BaseResponse
from app.schemas.search import SearchResponse, SearchResult, SearchHistoryRequest
from app.services.search.pipeline import SearchPipeline
from app.services.auth_service import AuthService
from typing import List, Optional

router = APIRouter(prefix="/search", tags=["Search"])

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
    q: str = Query(..., description="The search query"),
    current_user: Optional[dict] = Depends(get_optional_current_user),
    db: Session = Depends(get_db)
):
    user_id = get_optional_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    response = pipeline.execute(q, user_id)
    return BaseResponse(success=True, message="Search results fetched", data=response)

@router.get("/popular", response_model=BaseResponse[List[SearchResult]])
def get_popular_destinations(db: Session = Depends(get_db)):
    pipeline = SearchPipeline(db)
    results = pipeline.get_popular_destinations()
    return BaseResponse(success=True, message="Popular destinations fetched", data=results)

@router.get("/history", response_model=BaseResponse[List[SearchResult]])
def get_search_history(
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    user_id = get_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    results = pipeline.get_search_history(user_id)
    return BaseResponse(success=True, message="Search history fetched", data=results)

@router.post("/history", response_model=BaseResponse[bool])
def save_search_history(
    request: SearchHistoryRequest,
    current_user: dict = Depends(get_current_user),
    db: Session = Depends(get_db)
):
    user_id = get_user_id(current_user, db)
    pipeline = SearchPipeline(db)
    pipeline.save_search_history(
        user_id=user_id,
        query_text=request.query_text,
        location_id=request.selected_location_id,
        source=request.result_source,
        duration_ms=request.search_duration_ms
    )
    return BaseResponse(success=True, message="Search history saved", data=True)

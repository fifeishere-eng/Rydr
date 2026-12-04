from typing import List, Dict, Optional
import re
from sqlalchemy.orm import Session
from app.schemas.search import SearchResult, SearchResponse
from app.services.search.providers import SearchProvider, LocalSearchProvider, NullPlacesProvider
from app.services.search.ranking import RankingEngine, RankingContext
from app.models.search import SearchHistory
from app.models.transit import BusStop
from app.services.location_service import extract_coords


class SearchPipeline:
    def __init__(self, db: Session):
        self.db = db
        self.providers: List[SearchProvider] = [
            LocalSearchProvider(db),
            NullPlacesProvider(),
        ]
        self.ranking_engine = RankingEngine()

    def _normalize(self, query: str) -> str:
        normalized = query.lower().strip()
        normalized = re.sub(r"\s+", " ", normalized)
        return normalized

    def _tokenize(self, query: str) -> List[str]:
        return [t for t in query.split(" ") if t]

    def execute(self, raw_query: str, user_id: Optional[str] = None) -> SearchResponse:
        normalized_query = self._normalize(raw_query)
        if not normalized_query:
            return SearchResponse(suggestions=[])

        tokens = self._tokenize(normalized_query)

        all_candidates: List[SearchResult] = []
        for provider in self.providers:
            candidates = provider.search(tokens, user_id)
            all_candidates.extend(candidates)

        unique_candidates_dict: Dict[str, SearchResult] = {}
        for c in all_candidates:
            if c.id not in unique_candidates_dict:
                unique_candidates_dict[c.id] = c
        unique_candidates = list(unique_candidates_dict.values())

        context = RankingContext(raw_query=normalized_query, user_id=user_id)
        ranked_results = self.ranking_engine.rank_candidates(unique_candidates, context)

        return SearchResponse(
            suggestions=ranked_results[:20],
            saved_locations=[r for r in ranked_results if r.type == "Saved"],
            recent_searches=[],
        )

    def get_popular_destinations(self) -> List[SearchResult]:
        # Prefer actual terminal/hub bus stops stored in the database
        stops = (
            self.db.query(BusStop)
            .filter(BusStop.status == "active", BusStop.stop_type.in_(["terminal", "hub"]))
            .order_by(BusStop.confidence_score.desc(), BusStop.name.asc())
            .limit(8)
            .all()
        )
        if not stops:
            stops = (
                self.db.query(BusStop)
                .filter(BusStop.status == "active")
                .order_by(BusStop.confidence_score.desc(), BusStop.name.asc())
                .limit(8)
                .all()
            )
        results: List[SearchResult] = []
        for s in stops:
            lat, lng = extract_coords(s)
            if lat is None or lng is None:
                continue
            results.append(
                SearchResult(
                    id=s.id,
                    name=s.name,
                    type="Bus Stop",
                    latitude=lat,
                    longitude=lng,
                    relevance_score=float(s.confidence_score or 0.5),
                )
            )
        return results

    def get_search_history(self, user_id: str) -> List[SearchResult]:
        history = (
            self.db.query(SearchHistory)
            .filter(SearchHistory.user_id == user_id)
            .order_by(SearchHistory.created_at.desc())
            .limit(10)
            .all()
        )
        results: List[SearchResult] = []
        for h in history:
            lat, lng = 0.0, 0.0
            if h.selected_location_id:
                stop = self.db.query(BusStop).filter(BusStop.id == h.selected_location_id).first()
                if stop:
                    s_lat, s_lng = extract_coords(stop)
                    if s_lat is not None and s_lng is not None:
                        lat, lng = s_lat, s_lng
            results.append(
                SearchResult(
                    id=h.selected_location_id or h.id,
                    name=h.query_text,
                    type="Recent",
                    latitude=lat,
                    longitude=lng,
                )
            )
        return results

    def save_search_history(
        self,
        user_id: str,
        query_text: str,
        location_id: Optional[str],
        source: str,
        duration_ms: Optional[int] = None,
    ):
        history = SearchHistory(
            user_id=user_id,
            query_text=query_text,
            selected_location_id=location_id,
            result_source=source,
            search_duration_ms=duration_ms,
        )
        self.db.add(history)
        self.db.commit()

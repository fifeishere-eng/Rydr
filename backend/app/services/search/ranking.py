from typing import List
from app.schemas.search import SearchResult

class RankingContext:
    def __init__(self, raw_query: str, user_id: str = None):
        self.raw_query = raw_query.lower()
        self.user_id = user_id

class RankingEngine:
    def rank_candidates(self, candidates: List[SearchResult], context: RankingContext) -> List[SearchResult]:
        # Rule-based MVP implementation
        for candidate in candidates:
            score = 0.0
            name_lower = candidate.name.lower()
            
            # Exact Match
            if context.raw_query == name_lower:
                score += 100.0
            # Prefix Match
            elif name_lower.startswith(context.raw_query):
                score += 50.0
            # Partial Match
            elif context.raw_query in name_lower:
                score += 25.0
                
            # Boost for Saved locations
            if candidate.type == "Saved":
                score += 75.0
                
            # Boost for Bus Stops
            if candidate.type == "Bus Stop":
                score += 10.0

            candidate.relevance_score = score
            
        # Sort descending by relevance score
        candidates.sort(key=lambda x: x.relevance_score, reverse=True)
        return candidates

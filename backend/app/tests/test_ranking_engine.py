import pytest
from app.services.search.ranking import RankingEngine, RankingContext
from app.schemas.search import SearchResult

def test_ranking_engine_exact_match():
    engine = RankingEngine()
    context = RankingContext(raw_query="oshodi")
    
    candidates = [
        SearchResult(id="1", name="Oshodi Market", type="Bus Stop", latitude=0, longitude=0),
        SearchResult(id="2", name="oshodi", type="Bus Stop", latitude=0, longitude=0), # Exact match
        SearchResult(id="3", name="Oshodi Underbridge", type="Landmark", latitude=0, longitude=0)
    ]
    
    ranked = engine.rank_candidates(candidates, context)
    
    assert ranked[0].id == "2"
    assert ranked[0].relevance_score >= 100.0

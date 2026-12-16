from difflib import SequenceMatcher
import re
from typing import List, Optional
from app.schemas.search import SearchResult
from app.services.search.geocoding import (
    LAGOS_CENTER_LAT,
    LAGOS_CENTER_LNG,
    _haversine_meters,
    _is_locality_only_query,
    _strip_geographic_tails,
    normalize_spelling_variations,
    parse_address_query,
)


def _normalize_lagos_text(text: str) -> str:
    norm, _ = normalize_spelling_variations(text or "")
    return re.sub(r"\s+", " ", norm.lower()).strip()


def _fuzzy_token_hit(token: str, candidate_words: List[str]) -> float:
    if not token or not candidate_words:
        return 0.0
    if any(token in w for w in candidate_words):
        return 1.0
    if len(token) < 4:
        return 0.0
    best = max(SequenceMatcher(None, token, w).ratio() for w in candidate_words)
    return best if best >= 0.78 else 0.0


def _extract_leading_housenumber(text: str) -> Optional[str]:
    m = re.match(r"^\s*(?:no\.?\s*|number\s+|plot\s+|#)?(\d{1,5}[a-z]?)\b", (text or "").lower())
    return m.group(1) if m else None


class RankingContext:
    def __init__(
        self,
        raw_query: str,
        user_id: Optional[str] = None,
        bias_lat: Optional[float] = None,
        bias_lng: Optional[float] = None,
    ):
        self.raw_query = (raw_query or "").lower().strip()
        self.normalized_query = _normalize_lagos_text(self.raw_query)
        stripped_q = _strip_geographic_tails(self.raw_query)
        self.primary_segment = _normalize_lagos_text(stripped_q.split(",")[0].strip()) if stripped_q else self.normalized_query
        self.is_locality_only = _is_locality_only_query(parse_address_query(self.raw_query))
        self.tokens = [t for t in re.split(r"[\s,]+", self.normalized_query) if t]
        self.requested_housenumber = _extract_leading_housenumber(self.raw_query)
        self.has_house_number = self.requested_housenumber is not None
        self.wants_entrance = bool(re.search(r"\b(gate|entrance)\b", self.normalized_query))
        self.user_id = user_id
        self.bias_lat = bias_lat if bias_lat is not None else LAGOS_CENTER_LAT
        self.bias_lng = bias_lng if bias_lng is not None else LAGOS_CENTER_LNG


class RankingEngine:
    def rank_candidates(
        self, candidates: List[SearchResult], context: RankingContext
    ) -> List[SearchResult]:
        req_num = context.requested_housenumber
        req_core = re.match(r"^\d+", req_num).group(0) if req_num else None

        for candidate in candidates:
            score = 0.0
            name_lower = _normalize_lagos_text(candidate.name or "")
            subtitle_lower = _normalize_lagos_text(candidate.subtitle or "")
            combined = f"{name_lower} {subtitle_lower}".strip()

            # 1. Text match relevance
            if context.normalized_query == name_lower or context.raw_query == name_lower:
                score += 110.0
            elif context.primary_segment and name_lower == context.primary_segment:
                score += 85.0
            elif name_lower.startswith(context.normalized_query) or name_lower.startswith(context.raw_query):
                score += 65.0
            elif context.normalized_query and context.normalized_query in name_lower:
                score += 42.0
            elif context.normalized_query and context.normalized_query in combined:
                score += 24.0

            if context.tokens:
                name_words = [w for w in re.split(r"[^a-z0-9]+", name_lower) if w]
                combined_words = [w for w in re.split(r"[^a-z0-9]+", combined) if w]
                name_hits = sum(_fuzzy_token_hit(tok, name_words) for tok in context.tokens)
                combined_hits = sum(_fuzzy_token_hit(tok, combined_words) for tok in context.tokens)
                score += (name_hits / len(context.tokens)) * 32.0
                score += (combined_hits / len(context.tokens)) * 16.0

            # 2. House-number match vs mismatch handling (prevents "51" beating street match when "15" missing)
            cand_num: Optional[str] = None
            if candidate.address_components and candidate.address_components.housenumber:
                cand_num = re.sub(r"\s+", "", candidate.address_components.housenumber).lower()
            else:
                cand_num = _extract_leading_housenumber(candidate.name or "")

            housenumber_matched = False
            if req_num:
                cand_core = re.match(r"^\d+", cand_num).group(0) if cand_num else None
                if cand_num and cand_num == req_num:
                    score += 36.0
                    housenumber_matched = True
                elif req_core and cand_core and cand_core == req_core:
                    score += 22.0
                    housenumber_matched = True
                elif cand_num:
                    score -= 45.0

            # 3. Category & intent relevance
            if candidate.category == "saved":
                score += 60.0
            elif candidate.category == "entrance" or candidate.precision == "entrance":
                score += 26.0 if context.wants_entrance else 14.0
            elif candidate.is_transit_stop:
                # Internal Rydr stops get a helpful boost unless user clearly typed a house-number street address
                score += 14.0 if not context.has_house_number else -5.0
            elif context.has_house_number and candidate.category == "address" and housenumber_matched:
                score += 28.0
            elif context.has_house_number and candidate.precision == "street":
                score += 22.0
            elif candidate.category in ("address", "landmark", "street"):
                score += 10.0
            elif candidate.category == "neighbourhood":
                score += 6.0

            # 4. Precision bonus (prefer entrances/buildings/stops/streets over vague area centroids,
            #    except for pure locality/neighbourhood queries or house-number misses)
            if context.is_locality_only and not candidate.is_transit_stop:
                if candidate.precision == "neighbourhood":
                    score += 16.0
                elif candidate.precision == "area_centroid":
                    score += 8.0
                elif candidate.precision == "street":
                    score += 6.0
                elif candidate.precision == "building":
                    score += 1.0
            elif candidate.precision == "entrance":
                score += 12.0
            elif candidate.precision == "building":
                score += 10.0 if (not context.has_house_number or housenumber_matched) else 1.0
            elif candidate.precision == "bus_stop":
                score += 8.0
            elif candidate.precision == "street":
                score += 5.0
            elif candidate.precision == "neighbourhood":
                score += 2.0

            # 5. Geographic proximity bonus (soft tie-breaker within Lagos / near passenger)
            dist_km = _haversine_meters(
                context.bias_lat, context.bias_lng, candidate.latitude, candidate.longitude
            ) / 1000.0
            if dist_km <= 5.0:
                score += 10.0
            elif dist_km <= 20.0:
                score += 6.0
            elif dist_km <= 45.0:
                score += 3.0
            elif dist_km > 120.0:
                score -= 10.0

            candidate.relevance_score = round(score, 2)

        candidates.sort(key=lambda x: x.relevance_score, reverse=True)
        return candidates

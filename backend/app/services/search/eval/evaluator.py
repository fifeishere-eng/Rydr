"""
Standardized, provider-agnostic evaluation scorer across Google, Mapbox,
and Rydr's existing Photon/Nominatim baseline.

Enforces strict data-integrity & honesty invariants:
- Never classifies an approximate, interpolated, partial-match, or street/area
  result as an exact match.
- Never classifies a manual_pin as a provider-verified entrance.
- Excludes geographically irrelevant suggestions from the relevant-results count.
"""
from __future__ import annotations

import math
import re
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from app.services.search.eval.models import (
    CaseEvaluationRow,
    EndpointCallResult,
    EvalCandidate,
    EvalCase,
    LAGOS_METRO_LAT_MAX,
    LAGOS_METRO_LAT_MIN,
    LAGOS_METRO_LNG_MAX,
    LAGOS_METRO_LNG_MIN,
    ProviderEndpointSummary,
)
from app.services.search.eval.pricing_and_compliance import (
    COMPLIANCE_MATRIX,
    estimate_endpoint_cost,
)
from app.services.search.eval.safeguards import sanitize_match_summary


_APPROXIMATE_LOCATION_TYPES = {
    "approximate",
    "range_interpolated",
    "geometric_center",
    "interpolated",
}

_NON_LAGOS_RED_FLAGS = (
    "united kingdom",
    "london",
    "canada",
    "united states",
    "abuja",
    "kano",
    "port harcourt",
    "ibadan",
    "enugu",
    "kaduna",
)


def haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371000.0
    p1 = math.radians(lat1)
    p2 = math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.atan2(math.sqrt(a), math.sqrt(max(0.0, 1.0 - a)))


def _normalize_hn(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    cleaned = re.sub(r"\s+", "", str(raw)).lower().strip()
    return cleaned or None


def _extract_candidate_hn(cand: EvalCandidate) -> Optional[str]:
    if cand.housenumber:
        return _normalize_hn(cand.housenumber)
    m = re.match(r"^\s*(\d{1,5}[a-zA-Z]?)\b", cand.name or "")
    return _normalize_hn(m.group(1)) if m else None


_GENERIC_REGION_TOKENS = frozenset({"lagos", "nigeria"})


def _token_in_text(token: str, lower_haystack: str) -> bool:
    tok = token.strip().lower()
    if not tok:
        return False
    return bool(re.search(rf"(?<!\w){re.escape(tok)}(?!\w)", lower_haystack))


def _tokens_matched(tokens: Sequence[str], haystack: str) -> bool:
    if not tokens:
        return False
    lower = haystack.lower()
    if len(tokens) == 1:
        return _token_in_text(tokens[0], lower)
    hits = sum(1 for tok in tokens if _token_in_text(tok, lower))
    # Require majority (and at least 1 strong distinctive token) for multi-token names
    return hits >= math.ceil(len(tokens) * 0.6)


def _distinctive_target_tokens(case: EvalCase) -> Tuple[str, ...]:
    """
    Returns expected target tokens with overlapping locality tokens and generic
    region names stripped so building/landmark matching cannot pass solely on
    shared locality tokens (e.g. "ikeja" on Ikeja City Mall or "lagos" on UNILAG).
    Falls back to all `expected_street_tokens` when every expected token overlaps
    locality (e.g. `sur_04` National Stadium where "stadium" is also in locality).
    """
    ref = case.reference
    if not ref.expected_street_tokens:
        return ()
    locality_set = {tok.strip().lower() for tok in ref.expected_locality_tokens if tok.strip()}
    distinctive = tuple(
        tok
        for tok in ref.expected_street_tokens
        if tok.strip().lower() not in locality_set
        and tok.strip().lower() not in _GENERIC_REGION_TOKENS
    )
    return distinctive if distinctive else tuple(ref.expected_street_tokens)


def _target_identity_matches(case: EvalCase, haystack: str, locality_tokens_ok: bool) -> bool:
    """
    Verifies that a candidate genuinely identifies the expected destination rather
    than an unrelated nearby feature sharing locality tokens.

    - `neighbourhood` cases with empty `expected_street_tokens` (e.g. Shangisha)
      require an explicit `expected_locality_tokens` match.
    - `neighbourhood` landmark cases with `expected_street_tokens` (e.g. University
      of Lagos, Akoka) require BOTH locality match AND every distinctive target token
      so generic "Yaba" or "Akoka" cannot match.
    - `exact_house`, `building`, `street`, `entrance`, and `bus_stop` cases NEVER
      silently fall back to broad locality matching when `expected_street_tokens` is empty.
    - `building` / `landmark` cases require every distinctive non-locality token so
      unrelated buildings (e.g. "City Plaza, Ikeja" for "Ikeja City Mall") are rejected.
    """
    ref = case.reference
    tier = ref.expected_precision_tier
    lower = haystack.lower()

    if tier == "neighbourhood":
        if not locality_tokens_ok:
            return False
        if ref.expected_street_tokens:
            distinctive = _distinctive_target_tokens(case)
            return bool(distinctive) and all(_token_in_text(tok, lower) for tok in distinctive)
        return bool(ref.expected_locality_tokens) and locality_tokens_ok

    if not ref.expected_street_tokens:
        return False

    if tier == "building" or ref.category_group == "landmark":
        distinctive = _distinctive_target_tokens(case)
        return bool(distinctive) and all(_token_in_text(tok, lower) for tok in distinctive)

    return _tokens_matched(ref.expected_street_tokens, lower)


def _has_verified_entrance(cand: Optional[EvalCandidate]) -> bool:
    """
    Central guard: provider-verified entrance requires structured provider evidence
    (`provider_verified_entrance=True`), `precision == "entrance"`, never `manual_pin`,
    and never an autocomplete-suggestion-only prediction.
    """
    return bool(
        cand is not None
        and cand.provider_verified_entrance
        and cand.precision == "entrance"
        and cand.precision != "manual_pin"
        and not cand.is_autocomplete_suggestion_only
    )


def _precision_matches_expected_tier(cand: EvalCandidate, case: EvalCase) -> bool:
    """
    Central precision-tier contract enforced uniformly across all providers.
    Determines whether `cand` satisfies the precision tier required for exact
    destination resolution (`top_is_exact=True`):
    - `street`, `neighbourhood`, and `unresolved` cases can NEVER be exact.
    - Autocomplete suggestion-only candidates can NEVER be exact.
    - `manual_pin`, `street`, `neighbourhood`, and `area_centroid` candidates can NEVER be exact.
    - `exact_house` and `building` cases require `building` or `entrance` precision.
    - `entrance` cases require provider-verified `entrance` precision.
    - `bus_stop` cases require `bus_stop` precision.
    """
    if cand.is_autocomplete_suggestion_only:
        return False
    if cand.precision in ("street", "neighbourhood", "area_centroid", "manual_pin"):
        return False

    tier = case.reference.expected_precision_tier
    if tier in ("street", "neighbourhood", "unresolved"):
        return False
    if tier in ("exact_house", "building"):
        return cand.precision in ("building", "entrance")
    if tier == "entrance":
        return _has_verified_entrance(cand)
    if tier == "bus_stop":
        return cand.precision == "bus_stop"
    return False


def _is_candidate_geographically_relevant(cand: EvalCandidate, case: EvalCase) -> bool:
    ref = case.reference
    if ref.expect_unresolved:
        return False

    haystack = " ".join(
        p for p in [cand.name, cand.formatted_address, cand.street, cand.locality, cand.region, cand.country] if p
    ).lower()

    # Reject obvious overseas or wrong-Nigerian-state suggestions
    if any(flag in haystack for flag in _NON_LAGOS_RED_FLAGS):
        if "lagos" not in (cand.region or "").lower():
            return False

    if cand.latitude is not None and cand.longitude is not None:
        in_lagos = (
            LAGOS_METRO_LAT_MIN <= cand.latitude <= LAGOS_METRO_LAT_MAX
            and LAGOS_METRO_LNG_MIN <= cand.longitude <= LAGOS_METRO_LNG_MAX
        )
        if not in_lagos:
            return False
        if ref.locality_bbox is not None and not ref.locality_bbox.contains(cand.latitude, cand.longitude):
            # Allow slight edge margin only when backed by verified point within tolerance
            if (
                ref.verified_lat is not None
                and ref.verified_lng is not None
                and ref.verification_tolerance_meters is not None
            ):
                dist = haversine_meters(cand.latitude, cand.longitude, ref.verified_lat, ref.verified_lng)
                return dist <= ref.verification_tolerance_meters
            return False
        return True

    # Coordinate-less autocomplete suggestion: must mention an expected locality token,
    # OR mention Lagos together with the expected target identity tokens.
    if ref.expected_locality_tokens and any(_token_in_text(tok, haystack) for tok in ref.expected_locality_tokens):
        return True
    return _token_in_text("lagos", haystack) and _target_identity_matches(case, haystack, locality_tokens_ok=False)


# Documented denominator definitions for every ProviderEndpointSummary metric.
METRIC_DENOMINATORS: Dict[str, str] = {
    "successful_queries": "total_cases (all valid + negative-control cases; measures HTTP/API transport success)",
    "failed_queries": "total_cases",
    "resolution_rate_pct": "valid_cases (cases with expect_unresolved=False that returned >=1 geographically relevant candidate)",
    "geographic_relevance_rate_pct": "valid_cases",
    "unresolved_rate_pct": "valid_cases",
    "exact_house_street_rate_pct": "exact_house_street_eligible (valid cases expecting both a house number and street tokens)",
    "street_match_rate_pct": "street_eligible (valid cases with expected_precision_tier in {'exact_house', 'street'} and non-empty expected_street_tokens)",
    "building_match_rate_pct": "building_eligible (valid cases with expected_precision_tier in {'exact_house', 'building'} and non-empty expected_street_tokens)",
    "entrance_gate_rate_pct": "entrance_eligible (valid cases with expected_precision_tier == 'entrance' and non-empty expected_street_tokens)",
    "neighbourhood_match_rate_pct": "neighbourhood_eligible (valid cases with expected_precision_tier == 'neighbourhood')",
    "spelling_recovery_rate_pct": "spelling_cases (valid cases with is_spelling_variant=True)",
    "false_positive_rate_pct": "total_cases (negative controls returning any candidate, plus valid cases returning only geographically irrelevant candidates)",
    "false_exact_violations": "count over total_cases (at most 1 per case when top raw or selected relevant candidate makes an unsupported is_exact=True claim, or any negative-control candidate claims is_exact=True)",
    "cases_with_navigation_points": "count over valid_cases with top_navigation_point_count > 0 (distinct from verified entrances)",
}


def _is_exact_house_eligible(case: EvalCase) -> bool:
    ref = case.reference
    return (
        not ref.expect_unresolved
        and ref.expected_housenumber is not None
        and bool(ref.expected_street_tokens)
    )


def _is_street_eligible(case: EvalCase) -> bool:
    ref = case.reference
    return (
        not ref.expect_unresolved
        and ref.expected_precision_tier in ("exact_house", "street")
        and bool(ref.expected_street_tokens)
    )


def _is_building_eligible(case: EvalCase) -> bool:
    ref = case.reference
    return (
        not ref.expect_unresolved
        and ref.expected_precision_tier in ("exact_house", "building")
        and bool(ref.expected_street_tokens)
    )


def _is_entrance_eligible(case: EvalCase) -> bool:
    ref = case.reference
    return (
        not ref.expect_unresolved
        and ref.expected_precision_tier == "entrance"
        and bool(ref.expected_street_tokens)
    )


def _is_neighbourhood_eligible(case: EvalCase) -> bool:
    ref = case.reference
    return not ref.expect_unresolved and ref.expected_precision_tier == "neighbourhood"


def _candidate_haystack(cand: Optional[EvalCandidate]) -> str:
    if cand is None:
        return ""
    return " ".join(
        p for p in [cand.name, cand.formatted_address, cand.street, cand.locality, cand.region] if p
    ).lower()


def _evaluate_candidate_identity(
    cand: Optional[EvalCandidate], case: EvalCase
) -> Tuple[bool, bool, bool, bool, bool]:
    """
    Returns (hn_matches, street_tokens_ok, has_street_info, locality_tokens_ok, target_identity_ok)
    for a candidate evaluated against `case`.
    """
    if cand is None:
        return False, False, False, False, False

    ref = case.reference
    haystack = _candidate_haystack(cand)
    expected_hn = _normalize_hn(ref.expected_housenumber)
    cand_hn = _extract_candidate_hn(cand)
    hn_matches = bool(
        expected_hn is not None and cand_hn is not None and cand_hn == expected_hn
    )
    street_tokens_ok = bool(
        bool(ref.expected_street_tokens) and _tokens_matched(ref.expected_street_tokens, haystack)
    )
    has_street_info = bool(cand.street or street_tokens_ok)
    locality_tokens_ok = bool(
        not ref.expected_locality_tokens
        or any(_token_in_text(tok, haystack) for tok in ref.expected_locality_tokens)
    )
    target_identity_ok = _target_identity_matches(case, haystack, locality_tokens_ok)
    return hn_matches, street_tokens_ok, has_street_info, locality_tokens_ok, target_identity_ok


def _is_false_exact_claim(
    cand: EvalCandidate,
    case: EvalCase,
    *,
    geographically_relevant: bool,
    hn_matches: bool,
    has_street_info: bool,
    target_identity_ok: bool,
) -> bool:
    """
    Returns True iff the provider explicitly claimed `cand.is_exact=True` when the
    candidate does not satisfy geographic relevance, expected precision tier,
    non-approximate geometry, house-number/street requirements, or target identity.
    Imprecise candidates (`cand.is_exact=False`) never trigger a false-exact violation.
    """
    if not cand.is_exact:
        return False
    if not geographically_relevant:
        return True
    if cand.is_autocomplete_suggestion_only:
        return True
    if not _precision_matches_expected_tier(cand, case):
        return True
    if cand.partial_match:
        return True
    loc_type_lower = (cand.raw_location_type or "").lower()
    if any(approx in loc_type_lower for approx in _APPROXIMATE_LOCATION_TYPES):
        return True
    if case.reference.expected_housenumber and not hn_matches:
        return True
    if case.reference.expected_housenumber and not has_street_info:
        return True
    if not target_identity_ok:
        return True
    return False


def score_case_result(
    case: EvalCase,
    call_result: EndpointCallResult,
    *,
    allow_raw_provider_text: bool = False,
) -> CaseEvaluationRow:
    ref = case.reference
    all_cands = list(call_result.candidates or [])
    relevant = [c for c in all_cands if _is_candidate_geographically_relevant(c, case)]
    excluded_count = len(all_cands) - len(relevant)

    top_any = all_cands[0] if all_cands else None
    top = relevant[0] if relevant else None

    if ref.expect_unresolved:
        resolved = len(all_cands) > 0
        false_positive = resolved
        unresolved = not resolved
        false_exact = any(c.is_exact for c in all_cands)
        return CaseEvaluationRow(
            provider=call_result.provider,
            endpoint=call_result.endpoint,
            case_id=case.case_id,
            zone=ref.zone,
            category_group=ref.category_group,
            query=case.query,
            is_spelling_variant=case.is_spelling_variant,
            expect_unresolved=True,
            status=call_result.status,
            http_status=call_result.http_status,
            latency_ms=call_result.latency_ms,
            request_count=call_result.request_count,
            session_count=call_result.session_count,
            resolved=resolved,
            total_candidates=len(all_cands),
            relevant_candidates=0,
            excluded_irrelevant_candidates=len(all_cands),
            geographically_relevant=False,
            house_number_match=False,
            exact_house_street_match=False,
            street_match=False,
            building_match=False,
            entrance_gate_match=False,
            neighbourhood_match=False,
            spelling_recovered=False,
            false_positive=false_positive,
            unresolved=unresolved,
            false_exact_violation=false_exact,
            top_precision=top_any.precision if top_any else None,
            top_is_exact=False if top_any else None,
            top_provider_verified_entrance=_has_verified_entrance(top_any),
            top_entrance_count=(
                int(top_any.entrance_count)
                if (top_any and top_any.precision != "manual_pin" and not top_any.is_autocomplete_suggestion_only)
                else 0
            ),
            top_navigation_point_count=int(top_any.navigation_point_count) if top_any else 0,
            top_raw_location_type=top_any.raw_location_type if top_any else None,
            distance_to_verified_ref_meters=None,
            top_match_summary=sanitize_match_summary(
                call_result.provider,
                top_any.name if top_any else None,
                top_any.precision if top_any else None,
                allow_raw_provider_text=allow_raw_provider_text,
            ),
            error_message=call_result.error_message,
        )

    # Valid Lagos test case
    geographically_relevant = top is not None
    resolved = geographically_relevant
    unresolved = not resolved

    (
        top_hn_ok,
        street_tokens_ok,
        has_street_info,
        locality_tokens_ok,
        target_identity_ok,
    ) = _evaluate_candidate_identity(top, case)
    house_number_match = bool(top and geographically_relevant and top_hn_ok)

    is_approx_type = bool(
        top
        and any(
            approx in (top.raw_location_type or "").lower()
            for approx in _APPROXIMATE_LOCATION_TYPES
        )
    )

    exact_house_eligible = _is_exact_house_eligible(case)
    street_eligible = _is_street_eligible(case)
    building_eligible = _is_building_eligible(case)
    entrance_eligible = _is_entrance_eligible(case)
    neighbourhood_eligible = _is_neighbourhood_eligible(case)

    exact_house_street_match = bool(
        exact_house_eligible
        and top
        and geographically_relevant
        and house_number_match
        and street_tokens_ok
        and has_street_info
        and target_identity_ok
        and _precision_matches_expected_tier(top, case)
        and not top.partial_match
        and not is_approx_type
    )

    street_match = bool(
        street_eligible
        and top
        and geographically_relevant
        and street_tokens_ok
        and top.precision in ("street", "building", "entrance", "bus_stop")
    )

    # Preserve legitimate building matches for building/address-eligible cases matching target identity,
    # while never crediting a wrong-street or unrelated nearby building as a legitimate building match.
    building_match = bool(
        building_eligible
        and top
        and geographically_relevant
        and top.precision in ("building", "entrance")
        and target_identity_ok
    )

    # Strict rule: NEVER count a manual_pin, bare navigation point, or suggestion-only candidate
    # as a provider-verified entrance.
    entrance_gate_match = bool(
        entrance_eligible
        and top
        and geographically_relevant
        and _has_verified_entrance(top)
        and target_identity_ok
    )

    neighbourhood_match = bool(
        neighbourhood_eligible
        and top
        and geographically_relevant
        and top.precision == "neighbourhood"
        and locality_tokens_ok
        and target_identity_ok
    )

    spelling_recovered = bool(
        case.is_spelling_variant
        and geographically_relevant
        and target_identity_ok
    )

    # Valid query returning ONLY geographically irrelevant results counts as a false positive
    false_positive = bool(len(all_cands) > 0 and not geographically_relevant)

    top_any_violation = False
    if top_any is not None:
        if top_any is top:
            top_any_violation = _is_false_exact_claim(
                top_any,
                case,
                geographically_relevant=geographically_relevant,
                hn_matches=house_number_match,
                has_street_info=has_street_info,
                target_identity_ok=target_identity_ok,
            )
        else:
            (
                top_any_hn_ok,
                _,
                top_any_has_street,
                _,
                top_any_identity_ok,
            ) = _evaluate_candidate_identity(top_any, case)
            top_any_violation = _is_false_exact_claim(
                top_any,
                case,
                geographically_relevant=(top_any in relevant),
                hn_matches=top_any_hn_ok,
                has_street_info=top_any_has_street,
                target_identity_ok=top_any_identity_ok,
            )

    dist_meters: Optional[float] = None
    if (
        top is not None
        and top.latitude is not None
        and top.longitude is not None
        and ref.verified_lat is not None
        and ref.verified_lng is not None
    ):
        dist_meters = round(haversine_meters(top.latitude, top.longitude, ref.verified_lat, ref.verified_lng), 1)

    display_cand = top or top_any
    # Verified exact classification must respect expected_precision_tier, non-suggestion status,
    # and target identity centrally (even if a provider claimed is_exact=True).
    display_cand_violation = False
    display_is_exact: Optional[bool] = None
    if display_cand is not None:
        if display_cand is top_any:
            display_cand_violation = top_any_violation
        else:
            display_cand_violation = _is_false_exact_claim(
                display_cand,
                case,
                geographically_relevant=geographically_relevant,
                hn_matches=house_number_match,
                has_street_info=has_street_info,
                target_identity_ok=target_identity_ok,
            )
        display_is_exact = bool(
            display_cand.is_exact
            and not display_cand_violation
            and _precision_matches_expected_tier(display_cand, case)
        )

    # Record a false-exact violation if EITHER the provider's #1 raw candidate OR the
    # selected relevant candidate made an unsupported is_exact=True claim (single bool
    # per case -> never double-counted in summary totals).
    false_exact_violation = bool(top_any_violation or display_cand_violation)

    return CaseEvaluationRow(
        provider=call_result.provider,
        endpoint=call_result.endpoint,
        case_id=case.case_id,
        zone=ref.zone,
        category_group=ref.category_group,
        query=case.query,
        is_spelling_variant=case.is_spelling_variant,
        expect_unresolved=False,
        status=call_result.status,
        http_status=call_result.http_status,
        latency_ms=call_result.latency_ms,
        request_count=call_result.request_count,
        session_count=call_result.session_count,
        resolved=resolved,
        total_candidates=len(all_cands),
        relevant_candidates=len(relevant),
        excluded_irrelevant_candidates=excluded_count,
        geographically_relevant=geographically_relevant,
        house_number_match=house_number_match,
        exact_house_street_match=exact_house_street_match,
        street_match=street_match,
        building_match=building_match,
        entrance_gate_match=entrance_gate_match,
        neighbourhood_match=neighbourhood_match,
        spelling_recovered=spelling_recovered,
        false_positive=false_positive,
        unresolved=unresolved,
        false_exact_violation=false_exact_violation,
        top_precision=display_cand.precision if display_cand else None,
        top_is_exact=display_is_exact,
        top_provider_verified_entrance=_has_verified_entrance(display_cand),
        top_entrance_count=(
            int(display_cand.entrance_count)
            if (display_cand and display_cand.precision != "manual_pin" and not display_cand.is_autocomplete_suggestion_only)
            else 0
        ),
        top_navigation_point_count=int(display_cand.navigation_point_count) if display_cand else 0,
        top_raw_location_type=display_cand.raw_location_type if display_cand else None,
        distance_to_verified_ref_meters=dist_meters,
        top_match_summary=sanitize_match_summary(
            call_result.provider,
            display_cand.name if display_cand else None,
            display_cand.precision if display_cand else None,
            allow_raw_provider_text=allow_raw_provider_text,
        ),
        error_message=call_result.error_message,
    )


def _percentile(values: List[int], pct: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((pct / 100.0) * len(ordered))) - 1))
    return ordered[idx]


def _pct(num: int, denom: int) -> float:
    return round((100.0 * num / denom), 1) if denom > 0 else 0.0


def summarize_endpoint_rows(
    provider: str,
    endpoint: str,
    cases: Sequence[EvalCase],
    rows: Sequence[CaseEvaluationRow],
) -> ProviderEndpointSummary:
    case_by_id = {c.case_id: c for c in cases}
    valid_rows = [r for r in rows if not r.expect_unresolved]
    neg_rows = [r for r in rows if r.expect_unresolved]
    spelling_rows = [r for r in valid_rows if r.is_spelling_variant]
    hn_eligible_rows = [
        r for r in valid_rows if _is_exact_house_eligible(case_by_id[r.case_id])
    ]
    street_eligible_rows = [
        r for r in valid_rows if _is_street_eligible(case_by_id[r.case_id])
    ]
    building_eligible_rows = [
        r for r in valid_rows if _is_building_eligible(case_by_id[r.case_id])
    ]
    ent_eligible_rows = [
        r for r in valid_rows if _is_entrance_eligible(case_by_id[r.case_id])
    ]
    nbhd_eligible_rows = [
        r for r in valid_rows if _is_neighbourhood_eligible(case_by_id[r.case_id])
    ]

    statuses = {r.status for r in rows}
    if statuses == {"not_configured"}:
        availability = "not_configured"
    elif statuses == {"endpoint_unavailable"}:
        availability = "endpoint_unavailable"
    elif any(r.status != "ok" for r in rows):
        availability = "partial_errors"
    else:
        availability = "available"

    successful = sum(1 for r in rows if r.status == "ok")
    failed = len(rows) - successful

    resolved_count = sum(1 for r in valid_rows if r.resolved)
    geo_rel = sum(1 for r in valid_rows if r.geographically_relevant)
    unresolved_count = sum(1 for r in valid_rows if r.unresolved)

    # Every precision-tier numerator is summed strictly within its matching eligible population.
    exact_hn_matches = sum(1 for r in hn_eligible_rows if r.exact_house_street_match)
    street_matches = sum(1 for r in street_eligible_rows if r.street_match)
    building_matches = sum(1 for r in building_eligible_rows if r.building_match)
    entrance_matches = sum(1 for r in ent_eligible_rows if r.entrance_gate_match)
    nbhd_matches = sum(1 for r in nbhd_eligible_rows if r.neighbourhood_match)
    spelling_rec = sum(1 for r in spelling_rows if r.spelling_recovered)
    nav_point_cases = sum(1 for r in valid_rows if r.top_navigation_point_count > 0)
    # False positive rate across negative controls + valid queries with only irrelevant matches
    fp_count = sum(1 for r in rows if r.false_positive)
    false_exact_total = sum(1 for r in rows if r.false_exact_violation)
    excluded_total = sum(r.excluded_irrelevant_candidates for r in rows)

    latencies = [r.latency_ms for r in rows if r.status == "ok" or r.latency_ms > 0]
    total_requests = sum(r.request_count for r in rows)
    total_sessions = sum(r.session_count for r in rows)
    est_cost, per_1k, free_note = estimate_endpoint_cost(
        provider, endpoint, request_count=total_requests, session_count=total_sessions
    )

    limitations: List[str] = []
    unique_errors = sorted({r.error_message for r in rows if r.error_message})
    limitations.extend(unique_errors[:5])
    if availability == "not_configured":
        limitations.append(
            f"Credentials not configured in backend environment for {provider}; live requests were skipped safely."
        )
    elif availability == "endpoint_unavailable":
        limitations.append(
            f"Endpoint {provider}:{endpoint} was unavailable under the configured credentials/account."
        )

    return ProviderEndpointSummary(
        provider=provider,
        endpoint=endpoint,
        availability_status=availability,
        total_cases=len(rows),
        valid_cases=len(valid_rows),
        negative_control_cases=len(neg_rows),
        successful_queries=successful,
        failed_queries=failed,
        resolved_count=resolved_count,
        resolution_rate_pct=_pct(resolved_count, len(valid_rows)),
        geographically_relevant_count=geo_rel,
        geographic_relevance_rate_pct=_pct(geo_rel, len(valid_rows)),
        unresolved_count=unresolved_count,
        unresolved_rate_pct=_pct(unresolved_count, len(valid_rows)),
        exact_house_street_eligible=len(hn_eligible_rows),
        exact_house_street_matches=exact_hn_matches,
        exact_house_street_rate_pct=_pct(exact_hn_matches, len(hn_eligible_rows)),
        street_eligible=len(street_eligible_rows),
        street_matches=street_matches,
        street_match_rate_pct=_pct(street_matches, len(street_eligible_rows)),
        building_eligible=len(building_eligible_rows),
        building_matches=building_matches,
        building_match_rate_pct=_pct(building_matches, len(building_eligible_rows)),
        entrance_eligible=len(ent_eligible_rows),
        entrance_gate_matches=entrance_matches,
        entrance_gate_rate_pct=_pct(entrance_matches, len(ent_eligible_rows)),
        neighbourhood_eligible=len(nbhd_eligible_rows),
        neighbourhood_matches=nbhd_matches,
        neighbourhood_match_rate_pct=_pct(nbhd_matches, len(nbhd_eligible_rows)),
        spelling_cases=len(spelling_rows),
        spelling_recovered_count=spelling_rec,
        spelling_recovery_rate_pct=_pct(spelling_rec, len(spelling_rows)),
        cases_with_navigation_points=nav_point_cases,
        false_positive_count=fp_count,
        false_positive_rate_pct=_pct(fp_count, len(rows)),
        false_exact_violations=false_exact_total,
        excluded_irrelevant_suggestions_total=excluded_total,
        p50_latency_ms=_percentile(latencies, 50),
        p95_latency_ms=_percentile(latencies, 95),
        total_requests=total_requests,
        total_sessions=total_sessions,
        estimated_cost_usd_list_rate=est_cost,
        estimated_cost_per_1000_queries_usd=per_1k,
        free_tier_note=free_note,
        limitations=limitations,
        compliance_notes=list(COMPLIANCE_MATRIX.get(provider, [])),
    )


def evaluate_endpoint(
    provider: str,
    endpoint: str,
    call_fn: Callable[[str], EndpointCallResult],
    cases: Sequence[EvalCase],
    *,
    allow_raw_provider_text: bool = False,
) -> Tuple[ProviderEndpointSummary, List[CaseEvaluationRow]]:
    rows: List[CaseEvaluationRow] = []
    short_circuit_result: Optional[EndpointCallResult] = None

    for case in cases:
        if short_circuit_result is not None:
            # Avoid firing 40 wasted calls when an endpoint is unconfigured or 403/404 unavailable
            res = EndpointCallResult(
                provider=provider,
                endpoint=endpoint,
                status=short_circuit_result.status,
                http_status=short_circuit_result.http_status,
                latency_ms=0,
                request_count=0,
                session_count=0,
                endpoint_available=False,
                error_message=short_circuit_result.error_message,
            )
        else:
            res = call_fn(case.query)
            if (
                res.status in ("not_configured", "endpoint_unavailable") and not res.endpoint_available
            ) or res.status == "budget_exceeded":
                short_circuit_result = res

        rows.append(
            score_case_result(case, res, allow_raw_provider_text=allow_raw_provider_text)
        )

    summary = summarize_endpoint_rows(provider, endpoint, cases, rows)
    return summary, rows

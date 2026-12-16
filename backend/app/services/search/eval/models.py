"""
Standardized data models for isolated multi-provider Lagos geocoding evaluation.
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Tuple


# Broad Greater Lagos metropolitan geographic bounds for baseline relevance screening
LAGOS_METRO_LAT_MIN = 6.25
LAGOS_METRO_LAT_MAX = 6.75
LAGOS_METRO_LNG_MIN = 2.70
LAGOS_METRO_LNG_MAX = 4.35


@dataclass(frozen=True)
class LocalityBoundingBox:
    """
    Verified geographic bounding box for a Lagos zone / district.
    Used to validate geographic relevance without inventing synthetic point coordinates
    for unverified residential house numbers.
    """
    zone_name: str
    lat_min: float
    lat_max: float
    lng_min: float
    lng_max: float

    def contains(self, lat: float, lng: float) -> bool:
        return self.lat_min <= lat <= self.lat_max and self.lng_min <= lng <= self.lng_max


@dataclass(frozen=True)
class ExpectedLocationReference:
    """
    Independently stored ground-truth expectation for a single Lagos evaluation query.
    Never populated from evaluated provider outputs; `verified_lat`/`verified_lng` remain
    None unless backed by an independently verified source (such as Rydr's curated stops).
    """
    case_id: str
    zone: str
    category_group: str
    expected_locality: str
    expected_locality_tokens: Tuple[str, ...]
    expected_street_tokens: Tuple[str, ...]
    expected_housenumber: Optional[str]
    expected_precision_tier: str  # exact_house | street | building | entrance | neighbourhood | bus_stop | unresolved
    expect_unresolved: bool
    locality_bbox: Optional[LocalityBoundingBox]
    verified_lat: Optional[float] = None
    verified_lng: Optional[float] = None
    verification_tolerance_meters: Optional[float] = None
    coord_source: str = "district_bbox_only_no_invented_point"


@dataclass(frozen=True)
class EvalCase:
    case_id: str
    query: str
    reference: ExpectedLocationReference
    is_spelling_variant: bool = False
    paired_canonical_case_id: Optional[str] = None


@dataclass
class EvalCandidate:
    """Normalized location candidate returned by any evaluated provider endpoint."""
    name: str
    formatted_address: str
    latitude: Optional[float]
    longitude: Optional[float]
    provider: str
    endpoint: str
    # Strict precision taxonomy:
    # entrance | building | street | neighbourhood | area_centroid | bus_stop | manual_pin
    precision: str
    is_exact: bool = False
    # True ONLY when the provider returned an explicit mapped entrance / gate / routable entrance point.
    # Must NEVER be set True for a manually placed pin or street centroid.
    provider_verified_entrance: bool = False
    housenumber: Optional[str] = None
    street: Optional[str] = None
    locality: Optional[str] = None
    region: Optional[str] = None
    country: Optional[str] = None
    raw_location_type: Optional[str] = None
    partial_match: bool = False
    provider_place_id: Optional[str] = None
    entrance_count: int = 0
    navigation_point_count: int = 0
    is_autocomplete_suggestion_only: bool = False


@dataclass
class EndpointCallResult:
    """Result of executing one evaluation query against one provider endpoint."""
    provider: str
    endpoint: str
    # ok | not_configured | endpoint_unavailable | rate_limited | budget_exceeded | error
    status: str
    latency_ms: int
    request_count: int = 0
    session_count: int = 0
    http_status: Optional[int] = None
    candidates: List[EvalCandidate] = field(default_factory=list)
    error_message: Optional[str] = None
    endpoint_available: bool = True
    compliance_note: Optional[str] = None


@dataclass
class CaseEvaluationRow:
    """Standardized, provider-agnostic per-case evaluation metrics row."""
    provider: str
    endpoint: str
    case_id: str
    zone: str
    category_group: str
    query: str
    is_spelling_variant: bool
    expect_unresolved: bool
    status: str
    http_status: Optional[int]
    latency_ms: int
    request_count: int
    session_count: int
    resolved: bool
    total_candidates: int
    relevant_candidates: int
    excluded_irrelevant_candidates: int
    geographically_relevant: bool
    house_number_match: bool
    exact_house_street_match: bool
    street_match: bool
    building_match: bool
    entrance_gate_match: bool
    neighbourhood_match: bool
    spelling_recovered: bool
    false_positive: bool
    unresolved: bool
    false_exact_violation: bool
    top_precision: Optional[str]
    top_is_exact: Optional[bool]
    top_provider_verified_entrance: bool
    top_entrance_count: int
    top_navigation_point_count: int
    top_raw_location_type: Optional[str]
    distance_to_verified_ref_meters: Optional[float]
    # Note: top_label_redacted avoids storing restricted provider raw address records
    # unless explicitly permitted by provider terms.
    top_match_summary: Optional[str]
    error_message: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


@dataclass
class ProviderEndpointSummary:
    provider: str
    endpoint: str
    availability_status: str  # available | not_configured | endpoint_unavailable | partial_errors
    total_cases: int
    valid_cases: int
    negative_control_cases: int
    successful_queries: int
    failed_queries: int
    # Overall resolution & relevance (denominator: valid_cases)
    resolved_count: int
    resolution_rate_pct: float
    geographically_relevant_count: int
    geographic_relevance_rate_pct: float
    unresolved_count: int
    unresolved_rate_pct: float
    # Precision-tier-specific rates (each uses its own eligible-case denominator)
    exact_house_street_eligible: int
    exact_house_street_matches: int
    exact_house_street_rate_pct: float
    street_eligible: int
    street_matches: int
    street_match_rate_pct: float
    building_eligible: int
    building_matches: int
    building_match_rate_pct: float
    entrance_eligible: int
    entrance_gate_matches: int
    entrance_gate_rate_pct: float
    neighbourhood_eligible: int
    neighbourhood_matches: int
    neighbourhood_match_rate_pct: float
    # Spelling recovery (denominator: spelling_cases)
    spelling_cases: int
    spelling_recovered_count: int
    spelling_recovery_rate_pct: float
    # Navigation-point & data-integrity telemetry
    cases_with_navigation_points: int
    false_positive_count: int
    false_positive_rate_pct: float
    false_exact_violations: int
    excluded_irrelevant_suggestions_total: int
    p50_latency_ms: int
    p95_latency_ms: int
    total_requests: int
    total_sessions: int
    estimated_cost_usd_list_rate: float
    estimated_cost_per_1000_queries_usd: float
    free_tier_note: str
    limitations: List[str] = field(default_factory=list)
    compliance_notes: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

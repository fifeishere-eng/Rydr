"""
Single source of truth for Rydr routing path metrics, walking policy thresholds,
and MultiDiGraph / legacy DiGraph path step resolution.

Used jointly by RouteGenerationEngine, TravelTimeResolver, CostModel,
RouteScoringEngine, and JourneyBuilder so Dijkstra costs, ranked scores,
and displayed JourneyObject metrics never disagree.
"""

from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple, Union
import networkx as nx

from app.core.config import settings
from app.schemas.journey import RoutingPreferences
from app.services.routing.estimators import ETAEstimator, FareEstimator
from app.services.routing.graph_provider import ensure_multidigraph

EdgeStep = Tuple[str, str, Any]
CandidatePath = Union[List[EdgeStep], List[str]]
ResolvedEdgeStep = Tuple[str, str, Any, Dict[str, Any]]


@dataclass(frozen=True)
class WalkingPolicy:
    """
    Configurable walking policy separating the four passenger walking contexts plus a total cap:
    - direct: walking the entire journey without public transport (max_direct_walk_meters)
    - access: walking from origin to a boarding stop (max_access_walk_meters)
    - transfer: walking between two transit stops to connect services — max_transfer_walk_meters
      applies to EACH individual transfer walk leg
    - egress: walking from the final alighting stop to the destination (max_egress_walk_meters)
    - total: max_total_walk_meters applies CUMULATIVELY across all walking in the journey
    """

    max_direct_walk_meters: float = 1000.0
    direct_walk_prefer_transit_meters: float = 650.0
    comfortable_access_walk_meters: float = 900.0
    max_access_walk_meters: float = 1800.0
    comfortable_transfer_walk_meters: float = 400.0
    max_transfer_walk_meters: float = 1100.0
    comfortable_egress_walk_meters: float = 900.0
    max_egress_walk_meters: float = 1800.0
    max_total_walk_meters: float = 2200.0

    @classmethod
    def from_settings(cls, prefs: Optional[RoutingPreferences] = None) -> "WalkingPolicy":
        max_direct = float(
            prefs.max_direct_walk_meters
            if prefs and prefs.max_direct_walk_meters is not None
            else settings.ROUTING_MAX_DIRECT_WALK_METERS
        )
        prefer_transit = min(
            float(settings.ROUTING_DIRECT_WALK_PREFER_TRANSIT_METERS),
            max_direct,
        )
        max_access = float(
            prefs.max_access_walk_meters
            if prefs and prefs.max_access_walk_meters is not None
            else settings.ROUTING_MAX_ACCESS_WALK_METERS
        )
        comfortable_access = min(
            float(settings.ROUTING_COMFORTABLE_ACCESS_WALK_METERS),
            max_access,
        )
        max_transfer = float(
            prefs.max_transfer_walk_meters
            if prefs and prefs.max_transfer_walk_meters is not None
            else settings.ROUTING_MAX_TRANSFER_WALK_METERS
        )
        comfortable_transfer = min(
            float(settings.ROUTING_COMFORTABLE_TRANSFER_WALK_METERS),
            max_transfer,
        )
        max_egress = float(
            prefs.max_egress_walk_meters
            if prefs and prefs.max_egress_walk_meters is not None
            else settings.ROUTING_MAX_EGRESS_WALK_METERS
        )
        comfortable_egress = min(
            float(settings.ROUTING_COMFORTABLE_EGRESS_WALK_METERS),
            max_egress,
        )
        if prefs and prefs.max_total_walk_meters is not None:
            max_total = float(prefs.max_total_walk_meters)
        else:
            # If a caller raises a single-category cap above the default total ceiling
            # without explicitly overriding max_total_walk_meters, keep the ceiling coherent.
            max_total = max(
                float(settings.ROUTING_MAX_TOTAL_WALK_METERS),
                max_direct,
                max_access,
                max_egress,
            )

        return cls(
            max_direct_walk_meters=max_direct,
            direct_walk_prefer_transit_meters=prefer_transit,
            comfortable_access_walk_meters=comfortable_access,
            max_access_walk_meters=max_access,
            comfortable_transfer_walk_meters=comfortable_transfer,
            max_transfer_walk_meters=max_transfer,
            comfortable_egress_walk_meters=comfortable_egress,
            max_egress_walk_meters=max_egress,
            max_total_walk_meters=max_total,
        )

    def max_for_kind(self, walk_kind: str) -> float:
        kind = (walk_kind or "transfer").lower()
        if kind == "direct":
            return self.max_direct_walk_meters
        if kind == "access":
            return self.max_access_walk_meters
        if kind == "egress":
            return self.max_egress_walk_meters
        return self.max_transfer_walk_meters

    def comfortable_for_kind(self, walk_kind: str) -> float:
        kind = (walk_kind or "transfer").lower()
        if kind == "direct":
            return self.direct_walk_prefer_transit_meters
        if kind == "access":
            return self.comfortable_access_walk_meters
        if kind == "egress":
            return self.comfortable_egress_walk_meters
        return self.comfortable_transfer_walk_meters

    def walk_edge_cost(
        self,
        duration_minutes: float,
        distance_meters: float,
        walk_kind: str,
        minimize_walking: bool = False,
    ) -> float:
        """
        Progressive piecewise walking cost in effective minutes for Dijkstra.
        Returns +inf when distance exceeds the category maximum.
        """
        max_allowed = self.max_for_kind(walk_kind)
        if distance_meters > max_allowed + 1e-6:
            return float("inf")

        comfortable = self.comfortable_for_kind(walk_kind)
        base_mult = 3.0 if minimize_walking else 1.5
        if walk_kind == "direct":
            excess_mult = 7.0 if minimize_walking else 4.0
        else:
            excess_mult = 6.0 if minimize_walking else 3.5

        if distance_meters <= comfortable or distance_meters <= 0.0:
            return duration_minutes * base_mult

        comfort_fraction = max(0.0, min(1.0, comfortable / distance_meters))
        comfort_minutes = duration_minutes * comfort_fraction
        excess_minutes = duration_minutes * (1.0 - comfort_fraction)
        return (comfort_minutes * base_mult) + (excess_minutes * excess_mult)

    def progressive_walk_score(
        self,
        distance_meters: float,
        walk_kind: str,
        minimize_walking: bool = False,
    ) -> float:
        """
        Progressive piecewise walking penalty for RouteScoringEngine.
        Keeps short comfortable walks cheap while sharply penalising walks
        that exceed each category's comfortable distance.
        """
        if distance_meters <= 0.0:
            return 0.0

        comfortable = self.comfortable_for_kind(walk_kind)
        base_per_100m = 4.5 if minimize_walking else 2.0
        if walk_kind == "direct":
            excess_per_100m = 14.0 if minimize_walking else 8.0
        else:
            excess_per_100m = 11.0 if minimize_walking else 5.5

        if distance_meters <= comfortable:
            return (distance_meters / 100.0) * base_per_100m

        comfort_score = (comfortable / 100.0) * base_per_100m
        excess_score = ((distance_meters - comfortable) / 100.0) * excess_per_100m
        return comfort_score + excess_score


def is_disputed_edge(edge_data: Dict[str, Any]) -> bool:
    return str(edge_data.get("verification_status") or "").strip().lower() == "disputed"


def resolve_edge_fare(edge_data: Dict[str, Any]) -> Tuple[float, str]:
    """
    Canonical per-edge fare (NGN) and fare_type used identically by Dijkstra
    (prefer_cheapest weighting) and evaluate_path_metrics().
    Missing or negative sentinel (-1.0) fare estimates fall back to FareEstimator.
    """
    mode = str(edge_data.get("mode") or "bus").strip().lower()
    if mode == "walk":
        return 0.0, "verified"

    dist = float(edge_data.get("distance_meters", 0.0))
    raw_fare = edge_data.get("fare_estimate")
    if raw_fare is None or raw_fare == "":
        return float(FareEstimator.estimate_fare(mode, dist)), "model_estimate"
    try:
        fare_val = float(raw_fare)
    except (TypeError, ValueError):
        return float(FareEstimator.estimate_fare(mode, dist)), "model_estimate"
    if fare_val < 0.0:
        return float(FareEstimator.estimate_fare(mode, dist)), "model_estimate"
    return fare_val, str(edge_data.get("fare_type") or "model_estimate")


def estimate_boarding_wait_minutes(edge_data: Dict[str, Any]) -> int:
    """
    Canonical expected boarding wait (minutes) charged ONCE per boarded transit leg.
    Uses half-headway capped at 10 minutes when frequency is known, or a 5-minute default.
    """
    mode = str(edge_data.get("mode") or "bus").strip().lower()
    if mode == "walk":
        return 0
    raw_freq = edge_data.get("frequency_minutes")
    try:
        freq = float(raw_freq) if raw_freq is not None and raw_freq != "" else 0.0
    except (TypeError, ValueError):
        freq = 0.0
    if freq > 0.0:
        return max(1, int(round(min(freq / 2.0, 10.0))))
    return 5


def classify_walk_kind(
    u_data: Dict[str, Any],
    v_data: Dict[str, Any],
    edge_data: Dict[str, Any],
) -> str:
    """
    Classifies a walk edge as 'direct', 'access', 'egress', or 'transfer'.
    Prefers explicit edge metadata and falls back to Custom endpoint inspection.
    """
    explicit = str(edge_data.get("walk_kind") or "").strip().lower()
    if explicit in ("direct", "access", "transfer", "egress"):
        return explicit
    if edge_data.get("direct_walk"):
        return "direct"

    u_custom = str(u_data.get("type") or "") == "Custom"
    v_custom = str(v_data.get("type") or "") == "Custom"
    if u_custom and v_custom:
        return "direct"
    if u_custom:
        return "access"
    if v_custom:
        return "egress"
    return "transfer"


def _select_legacy_edge(edge_dict: Dict[Any, Dict[str, Any]]) -> Tuple[Any, Dict[str, Any]]:
    """
    Deterministic edge selector when a legacy caller passes a List[str] node path
    into a MultiDiGraph. Prefers non-disputed transit edges over walk transfers,
    then shortest duration, then stable key ordering.
    """
    if len(edge_dict) == 1:
        only_key = next(iter(edge_dict))
        return only_key, edge_dict[only_key]

    def _rank_key(item: Tuple[Any, Dict[str, Any]]) -> Tuple[int, int, float, str]:
        k, data = item
        disputed = 1 if is_disputed_edge(data) else 0
        mode = str(data.get("mode") or "bus").strip().lower()
        is_walk = 1 if mode == "walk" else 0
        dur = float(data.get("duration_minutes", 9999.0))
        return (disputed, is_walk, dur, str(k))

    return min(edge_dict.items(), key=_rank_key)


def resolve_edge_steps(
    graph: Union[nx.DiGraph, nx.MultiDiGraph],
    path: CandidatePath,
) -> List[ResolvedEdgeStep]:
    """
    Normalizes either a MultiDiGraph EdgeStep path `[(u, v, key), ...]`
    or a legacy node-list path `[n0, n1, ...]` into `[(u, v, key, edge_data), ...]`.
    """
    if not path:
        return []

    mg = ensure_multidigraph(graph)
    resolved: List[ResolvedEdgeStep] = []

    first = path[0]
    if isinstance(first, (tuple, list)) and len(first) == 3:
        for step in path:
            u, v, key = step  # type: ignore[misc]
            edge_data = mg.get_edge_data(u, v, key)
            if edge_data is None:
                # Fallback if GraphML key type differed (e.g. int 0 vs str "0")
                edge_dict = mg.get_edge_data(u, v) or {}
                if str(key) in edge_dict:
                    key = str(key)
                    edge_data = edge_dict[key]
                elif edge_dict:
                    key, edge_data = _select_legacy_edge(edge_dict)
                else:
                    continue
            resolved.append((str(u), str(v), key, edge_data))
        return resolved

    # Legacy List[str] node path
    node_path: List[str] = [str(n) for n in path]  # type: ignore[arg-type]
    for u, v in zip(node_path[:-1], node_path[1:]):
        edge_dict = mg.get_edge_data(u, v)
        if not edge_dict:
            continue
        key, edge_data = _select_legacy_edge(edge_dict)
        resolved.append((u, v, key, edge_data))
    return resolved


@dataclass
class EvaluatedLeg:
    mode: str
    walk_kind: str
    route_id: Optional[str]
    route_name: Optional[str]
    operator: Optional[str]
    verification_status: str
    duration_minutes: int
    wait_time_minutes: int
    distance_meters: int
    fare_estimate: float
    fare_type: str
    confidence_scores: List[float] = field(default_factory=list)
    steps: List[ResolvedEdgeStep] = field(default_factory=list)


@dataclass
class EvaluatedPath:
    legs: List[EvaluatedLeg]
    total_duration_minutes: int
    total_fare: float
    fare_type: str
    transfers: int
    access_walk_meters: int
    transfer_walk_meters: int
    max_single_transfer_walk_meters: int
    egress_walk_meters: int
    direct_walk_meters: int
    total_walking_meters: int
    confidence_score: float
    verification_status: str
    verification_statuses: List[str]
    is_walk_only: bool
    leg_count: int


def evaluate_path_metrics(
    graph: Union[nx.DiGraph, nx.MultiDiGraph],
    path: CandidatePath,
) -> EvaluatedPath:
    """
    Canonical path evaluation used identically by RouteScoringEngine and JourneyBuilder.
    - Groups consecutive edges into legs (never merging different walk categories).
    - Charges boarding wait ONCE per boarded transit leg (never per intermediate segment).
    - Trims <25m boundary walk stubs when transit legs exist BEFORE computing totals.
    """
    mg = ensure_multidigraph(graph)
    resolved_steps = resolve_edge_steps(mg, path)

    legs: List[EvaluatedLeg] = []
    leg_fare_types: List[set] = []

    current_leg: Optional[EvaluatedLeg] = None
    current_fare_types: set = set()

    for u, v, key, edge_data in resolved_steps:
        u_data = mg.nodes[u] if u in mg else {}
        v_data = mg.nodes[v] if v in mg else {}

        mode = str(edge_data.get("mode") or "bus").strip().lower()
        walk_kind = classify_walk_kind(u_data, v_data, edge_data) if mode == "walk" else ""
        dist = int(round(float(edge_data.get("distance_meters", 0.0))))
        raw_dur = edge_data.get("duration_minutes")
        if raw_dur is None or raw_dur == "":
            dur = max(1, int(round(ETAEstimator.estimate_minutes(mode, dist))))
        else:
            dur = max(1, int(round(float(raw_dur))))

        route_id = (str(edge_data.get("route_id")).strip() or None) if edge_data.get("route_id") is not None else None
        route_name = (str(edge_data.get("route_name")).strip() or None) if edge_data.get("route_name") is not None else None
        operator = (str(edge_data.get("operator")).strip() or None) if edge_data.get("operator") is not None else None
        ver_status = str(edge_data.get("verification_status") or "estimated").strip()

        fare, edge_fare_type = resolve_edge_fare(edge_data)

        conf = float(edge_data.get("confidence_score", 0.8))

        can_merge = (
            current_leg is not None
            and current_leg.mode == mode
            and (
                (mode == "walk" and current_leg.walk_kind == walk_kind)
                or (mode != "walk" and current_leg.route_id == route_id)
            )
        )

        if can_merge and current_leg is not None:
            current_leg.duration_minutes += dur
            current_leg.distance_meters += dist
            current_leg.fare_estimate = round(current_leg.fare_estimate + fare, 2)
            current_leg.confidence_scores.append(conf)
            current_leg.steps.append((u, v, key, edge_data))
            current_fare_types.add(edge_fare_type)
        else:
            if current_leg is not None:
                legs.append(current_leg)
                leg_fare_types.append(current_fare_types)

            wait_min = estimate_boarding_wait_minutes(edge_data) if mode != "walk" else 0
            current_fare_types = {edge_fare_type}
            current_leg = EvaluatedLeg(
                mode=mode,
                walk_kind=walk_kind,
                route_id=route_id,
                route_name=route_name,
                operator=operator,
                verification_status=ver_status,
                duration_minutes=dur,
                wait_time_minutes=wait_min,
                distance_meters=dist,
                fare_estimate=round(fare, 2),
                fare_type=edge_fare_type,
                confidence_scores=[conf],
                steps=[(u, v, key, edge_data)],
            )

    if current_leg is not None:
        legs.append(current_leg)
        leg_fare_types.append(current_fare_types)

    # Finalize per-leg fare_type
    for leg, ft_set in zip(legs, leg_fare_types):
        if len(ft_set) == 1:
            leg.fare_type = next(iter(ft_set))
        elif len(ft_set) > 1:
            leg.fare_type = "mixed"

    # Trim negligible (<25m) boundary walk stubs when transit legs exist
    has_transit_leg = any(leg.mode != "walk" for leg in legs)
    if has_transit_leg:
        if len(legs) >= 2 and legs[0].mode == "walk" and legs[0].distance_meters < 25:
            legs.pop(0)
        if len(legs) >= 2 and legs[-1].mode == "walk" and legs[-1].distance_meters < 25:
            legs.pop(-1)

    if not legs:
        return EvaluatedPath(
            legs=[],
            total_duration_minutes=0,
            total_fare=0.0,
            fare_type="verified",
            transfers=0,
            access_walk_meters=0,
            transfer_walk_meters=0,
            max_single_transfer_walk_meters=0,
            egress_walk_meters=0,
            direct_walk_meters=0,
            total_walking_meters=0,
            confidence_score=0.75,
            verification_status="verified",
            verification_statuses=[],
            is_walk_only=True,
            leg_count=0,
        )

    transit_legs = [leg for leg in legs if leg.mode != "walk"]
    is_walk_only = len(transit_legs) == 0
    transfers = max(0, len(transit_legs) - 1)

    access_walk = 0
    transfer_walk = 0
    max_single_transfer_walk = 0
    egress_walk = 0
    direct_walk = 0
    for leg in legs:
        if leg.mode != "walk":
            continue
        if is_walk_only or leg.walk_kind == "direct":
            direct_walk += leg.distance_meters
        elif leg.walk_kind == "access":
            access_walk += leg.distance_meters
        elif leg.walk_kind == "egress":
            egress_walk += leg.distance_meters
        else:
            transfer_walk += leg.distance_meters
            if leg.distance_meters > max_single_transfer_walk:
                max_single_transfer_walk = leg.distance_meters

    total_walk = access_walk + transfer_walk + egress_walk + direct_walk
    total_duration = max(1, sum(leg.duration_minutes + leg.wait_time_minutes for leg in legs))
    total_fare = round(sum(leg.fare_estimate for leg in legs), 2)

    all_conf = [c for leg in legs for c in leg.confidence_scores]
    avg_conf = round(sum(all_conf) / len(all_conf), 2) if all_conf else 0.75

    transit_fare_types = {leg.fare_type for leg in transit_legs}
    if not transit_fare_types:
        agg_fare_type = "verified"
    elif len(transit_fare_types) == 1:
        agg_fare_type = next(iter(transit_fare_types))
    else:
        agg_fare_type = "mixed"

    transit_ver_statuses = list(dict.fromkeys(leg.verification_status for leg in transit_legs))
    if not transit_ver_statuses:
        agg_ver_status = "verified"
    elif len(transit_ver_statuses) == 1:
        agg_ver_status = transit_ver_statuses[0]
    else:
        agg_ver_status = "mixed"

    return EvaluatedPath(
        legs=legs,
        total_duration_minutes=total_duration,
        total_fare=total_fare,
        fare_type=agg_fare_type,
        transfers=transfers,
        access_walk_meters=access_walk,
        transfer_walk_meters=transfer_walk,
        max_single_transfer_walk_meters=max_single_transfer_walk,
        egress_walk_meters=egress_walk,
        direct_walk_meters=direct_walk,
        total_walking_meters=total_walk,
        confidence_score=avg_conf,
        verification_status=agg_ver_status,
        verification_statuses=transit_ver_statuses,
        is_walk_only=is_walk_only,
        leg_count=len(legs),
    )

"""
Reproducible Lagos residential address coverage benchmark & quality evaluator.

Measures real resolution coverage across Lagos residential address patterns:
- Exact house + street addresses
- Nigerian address conventions (Plot, No., Flat/Block, Off, House, VI, GRA, Phase 1/2)
- Residential streets & estates (Mainland + Island)
- Common spelling variations and typos (e.g. Olasukanmi, Bourdilon, Admirality, Odekun)
- Entrances / estate gates and large campus landmarks
- Deliberately nonexistent negative controls (must stay 0% false positive)

Also enforces the core honesty invariant:
- Uncertain matches (street, neighbourhood, area_centroid, house-number miss, or spelling
  fallback) must NEVER be marked `is_exact=True`.

CLI usage (read-only live measurement):
    PYTHONPATH=backend python3 -m app.services.search.coverage_benchmark
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
import math
import time
from typing import Dict, List, Optional, Sequence, Tuple

from app.services.search.geocoding import GeocodingProvider, get_geocoding_provider


@dataclass(frozen=True)
class AddressBenchmarkCase:
    bucket: str
    query: str
    expected_tokens: Tuple[str, ...] = ()
    expect_unresolved: bool = False
    expect_entrance_or_street: bool = False


LAGOS_RESIDENTIAL_BENCHMARK_CASES: List[AddressBenchmarkCase] = [
    # Exact residential house + street
    AddressBenchmarkCase("exact_house", "15 Bourdillon Road, Ikoyi, Lagos", ("bourdillon",)),
    AddressBenchmarkCase("exact_house", "12e Admiralty Way, Lekki Phase 1", ("admiralty",)),
    AddressBenchmarkCase("exact_house", "5 Allen Avenue, Ikeja", ("allen",)),
    AddressBenchmarkCase("exact_house", "14 Adeola Odeku Street, Victoria Island", ("odeku",)),
    AddressBenchmarkCase("exact_house", "24 Isaac John Street, GRA Ikeja", ("isaac", "john")),
    AddressBenchmarkCase("exact_house", "18 Bode Thomas Street, Surulere", ("bode", "thomas")),
    AddressBenchmarkCase("exact_house", "10 Herbert Macaulay Way, Yaba", ("macaulay",)),
    AddressBenchmarkCase("exact_house", "7 Toyin Street, Ikeja", ("toyin",)),
    # Nigerian formats & abbreviations
    AddressBenchmarkCase("ng_format", "Plot 5, Admiralty Way, Lekki Phase 1", ("admiralty",)),
    AddressBenchmarkCase("ng_format", "No. 22 Awolowo Rd, Ikoyi", ("awolowo",)),
    AddressBenchmarkCase("ng_format", "Flat 2, Block 4, 15 Adeola Odeku St, VI", ("odeku",)),
    AddressBenchmarkCase("ng_format", "Off Admiralty Way, Lekki Ph 1", ("admiralty",)),
    AddressBenchmarkCase("ng_format", "House 8, Victoria Garden City, Ajah", ("victoria", "garden")),
    # Residential streets & estates
    AddressBenchmarkCase("residential_street", "Akin Olasunkanmi, Magodo Phase 2", ("olasunkanmi",)),
    AddressBenchmarkCase("residential_street", "Emmanuel Keshi Street, Magodo Phase 2", ("keshi",)),
    AddressBenchmarkCase("residential_street", "Chevron Drive, Lekki", ("chevron",)),
    AddressBenchmarkCase("residential_street", "Freedom Way, Lekki Phase 1", ("freedom",)),
    AddressBenchmarkCase("residential_street", "Festac Town 23 Road, Lagos", ("23", "festac")),
    AddressBenchmarkCase("estate_area", "Gbagada Phase 2, Lagos", ("gbagada",)),
    AddressBenchmarkCase("estate_area", "Omole Phase 1, Ikeja", ("omole",)),
    AddressBenchmarkCase("estate_area", "Ogudu GRA, Lagos", ("ogudu",)),
    # Spelling variations & common typos
    AddressBenchmarkCase("spelling_variant", "Akin Olasukanmi, Magodo Phase 2", ("olasunkanmi",)),
    AddressBenchmarkCase("spelling_variant", "15 Bourdilon Road, Ikoyi", ("bourdillon",)),
    AddressBenchmarkCase("spelling_variant", "Admirality Way, Lekki Phase 1", ("admiralty",)),
    AddressBenchmarkCase("spelling_variant", "Adeola Odekun Street, Victoria Island", ("odeku",)),
    AddressBenchmarkCase("spelling_variant", "Bode Tomas Street, Surulere", ("bode", "thomas")),
    AddressBenchmarkCase("spelling_variant", "Allen Avnue, Ikeja", ("allen",)),
    # Entrances / gates & large landmarks
    AddressBenchmarkCase("entrance_gate", "UNILAG Main Gate, Akoka", ("lagos", "gate"), expect_entrance_or_street=True),
    AddressBenchmarkCase("entrance_gate", "Magodo GRA Phase 2 Gate, Lagos", ("magodo",), expect_entrance_or_street=True),
    AddressBenchmarkCase("landmark", "University of Lagos, Akoka", ("university", "lagos")),
    # Deliberately nonexistent negative controls
    AddressBenchmarkCase("nonexistent", "999 Zyxwvut Imaginary Crescent, Lagos", expect_unresolved=True),
    AddressBenchmarkCase("nonexistent", "77 Qwertyuiop Phantom Close, Mars", expect_unresolved=True),
]


@dataclass
class CaseEvaluation:
    bucket: str
    query: str
    status: str
    provider: str
    latency_ms: int
    resolved: bool
    coherent_match: bool
    top_name: Optional[str]
    top_subtitle: Optional[str]
    category: Optional[str]
    precision: Optional[str]
    is_exact: Optional[bool]
    needs_pin_confirmation: Optional[bool]
    housenumber_requested: Optional[str]
    housenumber_matched: Optional[bool]
    spelling_corrected: Optional[bool]
    false_exact_violation: bool
    resolution_note: Optional[str] = None


@dataclass
class CoverageBenchmarkReport:
    total_cases: int
    valid_cases: int
    valid_resolved: int
    valid_coherent: int
    valid_resolution_rate_pct: float
    valid_coherent_rate_pct: float
    spelling_cases: int
    spelling_resolved: int
    spelling_coherent: int
    spelling_recovery_rate_pct: float
    housenumber_requested_count: int
    housenumber_matched_count: int
    negative_control_cases: int
    negative_false_positives: int
    false_exact_violations: int
    precision_breakdown: Dict[str, int] = field(default_factory=dict)
    bucket_breakdown: Dict[str, Dict[str, int]] = field(default_factory=dict)
    p50_latency_ms: int = 0
    p95_latency_ms: int = 0
    cases: List[CaseEvaluation] = field(default_factory=list)

    def to_dict(self) -> Dict:
        return asdict(self)


def _percentile(values: List[int], pct: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(math.ceil((pct / 100.0) * len(ordered))) - 1))
    return ordered[idx]


def evaluate_residential_coverage(
    provider: Optional[GeocodingProvider] = None,
    cases: Sequence[AddressBenchmarkCase] = LAGOS_RESIDENTIAL_BENCHMARK_CASES,
    inter_case_delay_seconds: float = 0.0,
) -> CoverageBenchmarkReport:
    geo = provider or get_geocoding_provider()
    evaluations: List[CaseEvaluation] = []
    precision_counts: Dict[str, int] = {}
    bucket_counts: Dict[str, Dict[str, int]] = {}
    latencies: List[int] = []

    for idx, case in enumerate(cases):
        if idx > 0 and inter_case_delay_seconds > 0:
            time.sleep(inter_case_delay_seconds)
        t0 = time.perf_counter()
        outcome = geo.resolve_address(case.query, limit=5)
        latency_ms = int(round((time.perf_counter() - t0) * 1000))
        latencies.append(latency_ms)

        top = outcome.results[0] if outcome.results else None
        resolved = top is not None

        haystack = f"{top.name if top else ''} {top.subtitle if top else ''}".lower()
        in_lagos_metro = bool(
            top is not None and 6.25 <= top.latitude <= 6.75 and 2.70 <= top.longitude <= 4.35
        )
        if case.expect_unresolved:
            coherent = not resolved
        elif not resolved or not in_lagos_metro:
            coherent = False
        elif not case.expected_tokens:
            coherent = True
        else:
            coherent = any(tok.lower() in haystack for tok in case.expected_tokens)

        # Honesty invariant: uncertain results must NEVER be flagged `is_exact=True`
        false_exact = False
        if top is not None and top.is_exact:
            if top.precision in ("street", "neighbourhood", "area_centroid", "manual_pin"):
                false_exact = True
            if outcome.housenumber_requested and outcome.housenumber_matched is not True:
                false_exact = True
            if top.spelling_corrected:
                false_exact = True

        prec_key = top.precision if top is not None else "unresolved"
        if not case.expect_unresolved:
            precision_counts[prec_key] = precision_counts.get(prec_key, 0) + 1

        b_entry = bucket_counts.setdefault(
            case.bucket, {"total": 0, "resolved": 0, "coherent": 0, "false_exact": 0}
        )
        b_entry["total"] += 1
        if resolved:
            b_entry["resolved"] += 1
        if coherent:
            b_entry["coherent"] += 1
        if false_exact:
            b_entry["false_exact"] += 1

        evaluations.append(
            CaseEvaluation(
                bucket=case.bucket,
                query=case.query,
                status=outcome.status,
                provider=outcome.provider,
                latency_ms=latency_ms,
                resolved=resolved,
                coherent_match=coherent,
                top_name=top.name if top else None,
                top_subtitle=top.subtitle if top else None,
                category=top.category if top else None,
                precision=top.precision if top else None,
                is_exact=top.is_exact if top else None,
                needs_pin_confirmation=top.needs_pin_confirmation if top else None,
                housenumber_requested=outcome.housenumber_requested,
                housenumber_matched=outcome.housenumber_matched,
                spelling_corrected=outcome.spelling_corrected,
                false_exact_violation=false_exact,
                resolution_note=outcome.resolution_note,
            )
        )

    valid_evals = [e for e in evaluations if e.bucket != "nonexistent"]
    spelling_evals = [e for e in evaluations if e.bucket == "spelling_variant"]
    neg_evals = [e for e in evaluations if e.bucket == "nonexistent"]
    hn_evals = [e for e in valid_evals if e.housenumber_requested]

    valid_resolved = sum(1 for e in valid_evals if e.resolved)
    valid_coherent = sum(1 for e in valid_evals if e.coherent_match)
    spelling_resolved = sum(1 for e in spelling_evals if e.resolved)
    spelling_coherent = sum(1 for e in spelling_evals if e.coherent_match)
    hn_matched = sum(1 for e in hn_evals if e.housenumber_matched is True)
    neg_fp = sum(1 for e in neg_evals if e.resolved)
    false_exact_total = sum(1 for e in evaluations if e.false_exact_violation)

    return CoverageBenchmarkReport(
        total_cases=len(evaluations),
        valid_cases=len(valid_evals),
        valid_resolved=valid_resolved,
        valid_coherent=valid_coherent,
        valid_resolution_rate_pct=round((100.0 * valid_resolved / len(valid_evals)), 1)
        if valid_evals
        else 0.0,
        valid_coherent_rate_pct=round((100.0 * valid_coherent / len(valid_evals)), 1)
        if valid_evals
        else 0.0,
        spelling_cases=len(spelling_evals),
        spelling_resolved=spelling_resolved,
        spelling_coherent=spelling_coherent,
        spelling_recovery_rate_pct=round((100.0 * spelling_coherent / len(spelling_evals)), 1)
        if spelling_evals
        else 0.0,
        housenumber_requested_count=len(hn_evals),
        housenumber_matched_count=hn_matched,
        negative_control_cases=len(neg_evals),
        negative_false_positives=neg_fp,
        false_exact_violations=false_exact_total,
        precision_breakdown=precision_counts,
        bucket_breakdown=bucket_counts,
        p50_latency_ms=_percentile(latencies, 50),
        p95_latency_ms=_percentile(latencies, 95),
        cases=evaluations,
    )


def main() -> None:
    # Pace live CLI runs politely so public Photon/Nominatim servers are never overloaded
    report = evaluate_residential_coverage(inter_case_delay_seconds=0.5)
    for c in report.cases:
        flag = "OK" if c.coherent_match and not c.false_exact_violation else "FAIL"
        print(
            f"[{flag:4}] [{c.bucket:18}] {c.latency_ms:5}ms | {c.provider:15} | "
            f"prec={str(c.precision):13} | exact={str(c.is_exact):5} | hn={str(c.housenumber_matched):5} | "
            f"{c.query}  ==>  {c.top_name} ({c.top_subtitle})"
        )
    summary = {
        "valid_resolved": f"{report.valid_resolved}/{report.valid_cases} ({report.valid_resolution_rate_pct}%)",
        "valid_coherent": f"{report.valid_coherent}/{report.valid_cases} ({report.valid_coherent_rate_pct}%)",
        "spelling_recovery": f"{report.spelling_coherent}/{report.spelling_cases} ({report.spelling_recovery_rate_pct}%)",
        "housenumber_matched": f"{report.housenumber_matched_count}/{report.housenumber_requested_count}",
        "negative_false_positives": f"{report.negative_false_positives}/{report.negative_control_cases}",
        "false_exact_violations": report.false_exact_violations,
        "precision_breakdown": report.precision_breakdown,
        "p50_latency_ms": report.p50_latency_ms,
        "p95_latency_ms": report.p95_latency_ms,
    }
    print("\n--- COVERAGE REPORT ---")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()

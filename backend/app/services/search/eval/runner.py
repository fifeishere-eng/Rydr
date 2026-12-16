"""
Reproducible CLI runner and report exporter for the isolated
Rydr Google vs Mapbox vs Photon/Nominatim location-provider evaluation.

Usage:
    PYTHONPATH=backend python3 -m app.services.search.eval.runner \
      --output-dir backend/eval_reports/lagos_provider_eval

Optional backend-only environment variables (NEVER place in frontend/.env):
    GOOGLE_EVAL_API_KEY or GOOGLE_MAPS_API_KEY
    MAPBOX_EVAL_ACCESS_TOKEN or MAPBOX_ACCESS_TOKEN
"""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import json
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from app.services.search.eval.dataset import load_lagos_40_dataset
from app.services.search.eval.evaluator import METRIC_DENOMINATORS, evaluate_endpoint
from app.services.search.eval.google_adapter import GoogleEvaluationAdapter
from app.services.search.eval.mapbox_adapter import MapboxEvaluationAdapter
from app.services.search.eval.models import (
    CaseEvaluationRow,
    EvalCase,
    ProviderEndpointSummary,
)
from app.services.search.eval.pricing_and_compliance import COMPLIANCE_MATRIX
from app.services.search.eval.rydr_baseline_adapter import RydrBaselineEvaluationAdapter
from app.services.search.eval.safeguards import ProviderBudgetGuard


def run_provider_evaluation(
    *,
    providers: Sequence[str] = ("rydr_baseline", "google", "mapbox"),
    endpoints: Optional[Sequence[str]] = None,
    cases: Optional[Sequence[EvalCase]] = None,
    max_cases: Optional[int] = None,
    max_requests_per_provider: int = 200,
    pace_seconds: float = 0.35,
    allow_raw_provider_text: bool = False,
    baseline_adapter: Optional[RydrBaselineEvaluationAdapter] = None,
    google_adapter: Optional[GoogleEvaluationAdapter] = None,
    mapbox_adapter: Optional[MapboxEvaluationAdapter] = None,
) -> Dict:
    eval_cases = list(cases) if cases is not None else load_lagos_40_dataset()
    if max_cases is not None:
        eval_cases = eval_cases[: max(1, int(max_cases))]
    summaries: List[ProviderEndpointSummary] = []
    all_rows: List[CaseEvaluationRow] = []

    requested = {p.strip().lower() for p in providers}
    requested_endpoints = (
        {e.strip().lower() for e in endpoints if e.strip()} if endpoints else None
    )

    if "rydr_baseline" in requested:
        base = baseline_adapter or RydrBaselineEvaluationAdapter(
            budget=ProviderBudgetGuard(
                "rydr_baseline",
                max_requests=max_requests_per_provider,
                min_interval_seconds=max(pace_seconds, 0.5),
            )
        )
        if requested_endpoints is None or base.endpoint_id.lower() in requested_endpoints:
            s, r = evaluate_endpoint(
                base.provider_id,
                base.endpoint_id,
                base.resolve,
                eval_cases,
                allow_raw_provider_text=True,  # OSM ODbL permits displaying matched place names
            )
            summaries.append(s)
            all_rows.extend(r)

    if "google" in requested:
        g_adapter = google_adapter or GoogleEvaluationAdapter(
            budget=ProviderBudgetGuard(
                "google",
                max_requests=max_requests_per_provider,
                min_interval_seconds=pace_seconds,
            )
        )
        google_endpoints = [
            ("places_autocomplete_and_details", g_adapter.places_autocomplete_and_details),
            ("geocoding_v3", g_adapter.geocoding_v3),
            ("geocoding_v4_destinations", g_adapter.geocoding_v4_destinations),
        ]
        for ep_name, fn in google_endpoints:
            if requested_endpoints is not None and ep_name.lower() not in requested_endpoints:
                continue
            s, r = evaluate_endpoint(
                g_adapter.provider_id,
                ep_name,
                fn,
                eval_cases,
                allow_raw_provider_text=allow_raw_provider_text,
            )
            summaries.append(s)
            all_rows.extend(r)

    if "mapbox" in requested:
        m_adapter = mapbox_adapter or MapboxEvaluationAdapter(
            budget=ProviderBudgetGuard(
                "mapbox",
                max_requests=max_requests_per_provider,
                min_interval_seconds=pace_seconds,
            )
        )
        mapbox_endpoints = [
            ("searchbox_suggest_and_retrieve", m_adapter.searchbox_suggest_and_retrieve),
            ("searchbox_forward", m_adapter.searchbox_forward),
            ("temporary_geocoding_v6", m_adapter.temporary_geocoding_v6),
        ]
        for ep_name, fn in mapbox_endpoints:
            if requested_endpoints is not None and ep_name.lower() not in requested_endpoints:
                continue
            s, r = evaluate_endpoint(
                m_adapter.provider_id,
                ep_name,
                fn,
                eval_cases,
                allow_raw_provider_text=allow_raw_provider_text,
            )
            summaries.append(s)
            all_rows.extend(r)

    return {
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "dataset_case_count": len(eval_cases),
        "dataset_valid_count": sum(1 for c in eval_cases if not c.reference.expect_unresolved),
        "dataset_negative_control_count": sum(1 for c in eval_cases if c.reference.expect_unresolved),
        "dataset_zones": sorted({c.reference.zone for c in eval_cases if not c.reference.expect_unresolved}),
        "raw_commercial_provider_text_persisted": allow_raw_provider_text,
        "metric_denominators": METRIC_DENOMINATORS,
        "summaries": [s.to_dict() for s in summaries],
        "compliance_matrix": COMPLIANCE_MATRIX,
        "dataset": [
            {
                "case_id": c.case_id,
                "zone": c.reference.zone,
                "category_group": c.reference.category_group,
                "query": c.query,
                "is_spelling_variant": c.is_spelling_variant,
                "expected_locality": c.reference.expected_locality,
                "expected_housenumber": c.reference.expected_housenumber,
                "expected_precision_tier": c.reference.expected_precision_tier,
                "coord_source": c.reference.coord_source,
            }
            for c in eval_cases
        ],
        "rows": [r.to_dict() for r in all_rows],
    }


def render_markdown_report(result: Dict) -> str:
    lines: List[str] = [
        "# Rydr — Lagos Location Provider Evaluation Report",
        "",
        f"- **Generated (UTC):** `{result['generated_at_utc']}`",
        f"- **Dataset:** `{result['dataset_case_count']}` cases (`{result['dataset_valid_count']}` valid Lagos cases across `{len(result['dataset_zones'])}` zones + `{result['dataset_negative_control_count']}` negative controls)",
        f"- **Commercial raw result persistence:** `{result['raw_commercial_provider_text_persisted']}` (non-persistent by default per Google & Mapbox terms)",
        "",
        "## 1. Provider & Endpoint Summary",
        "",
        "| Provider | Endpoint | Status | Ok / Fail | Resolved | Exact House+Street | Street | Building | Entrance/Gate | Neighbourhood | Geo Relevant | Spelling Recovery | Nav Points | False Positives | Unresolved | False-Exact | p50 / p95 (ms) | Reqs (Sessions) | Est. Cost (USD) |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for s in result["summaries"]:
        lines.append(
            f"| `{s['provider']}` | `{s['endpoint']}` | `{s['availability_status']}` | "
            f"{s['successful_queries']}/{s['failed_queries']} | "
            f"{s['resolved_count']}/{s['valid_cases']} ({s['resolution_rate_pct']}%) | "
            f"{s['exact_house_street_matches']}/{s['exact_house_street_eligible']} ({s['exact_house_street_rate_pct']}%) | "
            f"{s['street_matches']}/{s['street_eligible']} ({s['street_match_rate_pct']}%) | "
            f"{s['building_matches']}/{s['building_eligible']} ({s['building_match_rate_pct']}%) | "
            f"{s['entrance_gate_matches']}/{s['entrance_eligible']} ({s['entrance_gate_rate_pct']}%) | "
            f"{s['neighbourhood_matches']}/{s['neighbourhood_eligible']} ({s['neighbourhood_match_rate_pct']}%) | "
            f"{s['geographically_relevant_count']}/{s['valid_cases']} ({s['geographic_relevance_rate_pct']}%) | "
            f"{s['spelling_recovered_count']}/{s['spelling_cases']} ({s['spelling_recovery_rate_pct']}%) | "
            f"{s['cases_with_navigation_points']}/{s['valid_cases']} | "
            f"{s['false_positive_count']}/{s['total_cases']} ({s['false_positive_rate_pct']}%) | "
            f"{s['unresolved_count']}/{s['valid_cases']} ({s['unresolved_rate_pct']}%) | "
            f"{s['false_exact_violations']} | "
            f"{s['p50_latency_ms']} / {s['p95_latency_ms']} | "
            f"{s['total_requests']} ({s['total_sessions']}) | "
            f"${s['estimated_cost_usd_list_rate']:.4f} (${s['estimated_cost_per_1000_queries_usd']:.2f}/1k) |"
        )

    lines.extend(["", "## 2. Required Magodo Pair Comparison (`mag_01` & `mag_02`)", ""])
    lines.append("| Provider | Endpoint | Case | Query | Status | Precision | Exact? | Street Match | Geo Relevant | Latency (ms) | Summary |")
    lines.append("|---|---|---|---|---|---|---|---:|---:|---:|---|")
    for r in result["rows"]:
        if r["case_id"] in ("mag_01", "mag_02"):
            lines.append(
                f"| `{r['provider']}` | `{r['endpoint']}` | `{r['case_id']}` | {r['query']} | `{r['status']}` | "
                f"`{r['top_precision']}` | `{r['top_is_exact']}` | `{r['street_match']}` | "
                f"`{r['geographically_relevant']}` | {r['latency_ms']} | {r['top_match_summary'] or '—'} |"
            )

    lines.extend(["", "## 3. Access & Coverage Limitations", ""])
    for s in result["summaries"]:
        lines.append(f"### `{s['provider']}:{s['endpoint']}` (`{s['availability_status']}`)")
        lines.append(f"- **Free tier / billing note:** {s['free_tier_note']}")
        if s["limitations"]:
            for lim in s["limitations"]:
                lines.append(f"- {lim}")
        else:
            lines.append("- No endpoint availability errors encountered during this run.")
        lines.append("")

    lines.extend(["## 4. Compliance Considerations", ""])
    for prov, notes in result["compliance_matrix"].items():
        lines.append(f"### `{prov}`")
        for note in notes:
            lines.append(f"- {note}")
        lines.append("")

    return "\n".join(lines)


def export_evaluation_artifacts(result: Dict, output_dir: Path) -> Tuple[Path, Path, Path]:
    output_dir.mkdir(parents=True, exist_ok=True)
    json_path = output_dir / "evaluation_results.json"
    csv_path = output_dir / "evaluation_results.csv"
    md_path = output_dir / "comparison_report.md"

    json_path.write_text(json.dumps(result, indent=2), encoding="utf-8")

    rows = result.get("rows") or []
    fieldnames = list(rows[0].keys()) if rows else []
    with csv_path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        if fieldnames:
            writer.writeheader()
            writer.writerows(rows)

    md_path.write_text(render_markdown_report(result), encoding="utf-8")
    return json_path, csv_path, md_path


def main(argv: Optional[Sequence[str]] = None) -> None:
    parser = argparse.ArgumentParser(
        description="Run isolated Lagos location-provider evaluation (Rydr baseline vs Google vs Mapbox)."
    )
    parser.add_argument(
        "--providers",
        default="rydr_baseline,google,mapbox",
        help="Comma-separated providers to evaluate (rydr_baseline,google,mapbox).",
    )
    parser.add_argument(
        "--endpoints",
        default="",
        help=(
            "Optional comma-separated endpoint filter (e.g. geocoding_v4_destinations,"
            "places_autocomplete_and_details,searchbox_suggest_and_retrieve,temporary_geocoding_v6)."
        ),
    )
    parser.add_argument(
        "--max-cases",
        type=int,
        default=None,
        help="Optional cap on number of benchmark cases to run (useful for no-cost pilot runs).",
    )
    parser.add_argument(
        "--max-requests-per-provider",
        type=int,
        default=200,
        help="Hard per-provider HTTP request cap (0 blocks all outbound HTTP requests).",
    )
    parser.add_argument(
        "--pace-seconds",
        type=float,
        default=0.35,
        help="Minimum inter-request pacing delay in seconds.",
    )
    parser.add_argument(
        "--output-dir",
        default=str(Path(__file__).resolve().parents[4] / "eval_reports" / "lagos_provider_eval"),
        help="Directory to write evaluation_results.json, evaluation_results.csv, and comparison_report.md.",
    )
    parser.add_argument(
        "--allow-raw-provider-text",
        action="store_true",
        help="Opt-in ONLY when your provider license explicitly permits persisting raw place names.",
    )
    args = parser.parse_args(argv)

    providers = [p.strip() for p in args.providers.split(",") if p.strip()]
    endpoints = [e.strip() for e in args.endpoints.split(",") if e.strip()] or None
    result = run_provider_evaluation(
        providers=providers,
        endpoints=endpoints,
        max_cases=args.max_cases,
        max_requests_per_provider=args.max_requests_per_provider,
        pace_seconds=args.pace_seconds,
        allow_raw_provider_text=bool(args.allow_raw_provider_text),
    )
    json_path, csv_path, md_path = export_evaluation_artifacts(result, Path(args.output_dir))
    print(f"Exported JSON: {json_path}")
    print(f"Exported CSV:  {csv_path}")
    print(f"Exported MD:   {md_path}\n")
    print(json.dumps(result["summaries"], indent=2))


if __name__ == "__main__":
    main()

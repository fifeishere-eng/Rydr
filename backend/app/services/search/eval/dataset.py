"""
Loader for the independent 40-case Lagos ground-truth evaluation dataset.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, List

from app.services.search.eval.models import (
    EvalCase,
    ExpectedLocationReference,
    LocalityBoundingBox,
)

DATASET_FILE = Path(__file__).resolve().parent / "lagos_40_ground_truth.json"

REQUIRED_ZONES = (
    "magodo_shangisha",
    "ikeja_gra",
    "victoria_island",
    "lekki",
    "yaba_akoka",
    "surulere",
    "festac",
    "ikoyi",
)


def load_lagos_40_dataset(path: Path = DATASET_FILE) -> List[EvalCase]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    zones_raw: Dict[str, dict] = raw.get("zones") or {}
    bboxes: Dict[str, LocalityBoundingBox] = {
        key: LocalityBoundingBox(
            zone_name=val["zone_name"],
            lat_min=float(val["lat_min"]),
            lat_max=float(val["lat_max"]),
            lng_min=float(val["lng_min"]),
            lng_max=float(val["lng_max"]),
        )
        for key, val in zones_raw.items()
    }

    cases: List[EvalCase] = []
    for entry in raw.get("cases") or []:
        zone = str(entry["zone"])
        ref = ExpectedLocationReference(
            case_id=str(entry["case_id"]),
            zone=zone,
            category_group=str(entry["category_group"]),
            expected_locality=str(entry["expected_locality"]),
            expected_locality_tokens=tuple(str(t) for t in (entry.get("expected_locality_tokens") or [])),
            expected_street_tokens=tuple(str(t) for t in (entry.get("expected_street_tokens") or [])),
            expected_housenumber=entry.get("expected_housenumber"),
            expected_precision_tier=str(entry["expected_precision_tier"]),
            expect_unresolved=bool(entry.get("expect_unresolved", False)),
            locality_bbox=bboxes.get(zone),
            verified_lat=float(entry["verified_lat"]) if entry.get("verified_lat") is not None else None,
            verified_lng=float(entry["verified_lng"]) if entry.get("verified_lng") is not None else None,
            verification_tolerance_meters=(
                float(entry["verification_tolerance_meters"])
                if entry.get("verification_tolerance_meters") is not None
                else None
            ),
            coord_source=str(entry.get("coord_source") or "district_bbox_only_no_invented_point"),
        )
        cases.append(
            EvalCase(
                case_id=ref.case_id,
                query=str(entry["query"]),
                reference=ref,
                is_spelling_variant=bool(entry.get("is_spelling_variant", False)),
                paired_canonical_case_id=entry.get("paired_canonical_case_id"),
            )
        )
    return cases

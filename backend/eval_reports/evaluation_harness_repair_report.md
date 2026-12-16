# Rydr — Offline Evaluation Harness Repair Report (Google Pilot Audit)

- **Generated (UTC):** `2026-12-11`
- **Repository:** `/Users/curacel/Documents/Rydr/BusRide/`
- **Scope:** Isolated evaluation harness repairs (`backend/app/services/search/eval/` and `backend/app/tests/test_provider_evaluation.py`) only.

---

## 1. Initial Git Status and Pre-Existing Changes

Before any edits were made, `git -C /Users/curacel/Documents/Rydr/BusRide status --short` reported:

```text
 M frontend/src/screens/auth/SignInScreen.tsx
 M frontend/src/screens/auth/SignUpScreen.tsx
 M frontend/src/services/firebase/config.ts
 M frontend/src/services/firebase/firebaseAuthService.ts
 M frontend/src/store/useAuthStore.ts
 M frontend/tests/firebaseAuthAndSync.test.mjs
?? JWT.rtf
?? backend/app/services/search/eval/
?? backend/app/tests/test_provider_evaluation.py
?? backend/eval_reports/
```

All 6 modified Firebase Auth frontend files, untracked private file `JWT.rtf`, existing ground-truth dataset, and all existing pilot reports (`pilot_google_v4/`, `pilot_google_places/`, `lagos_provider_eval/`, `google_pilot_comparison_audit.md`) were preserved completely untouched.

---

## 2. Files Inspected

- `backend/app/services/search/eval/google_adapter.py`
- `backend/app/services/search/eval/evaluator.py`
- `backend/app/services/search/eval/models.py`
- `backend/app/services/search/eval/runner.py`
- `backend/app/services/search/eval/lagos_40_ground_truth.json` (read-only inspection of all 40 cases' eligibility tiers)
- `backend/app/tests/test_provider_evaluation.py`
- `backend/eval_reports/google_pilot_comparison_audit.md`
- `backend/eval_reports/pilot_google_v4/` (`evaluation_results.json`, `evaluation_results.csv`, `comparison_report.md`)
- `backend/eval_reports/pilot_google_places/` (`evaluation_results.json`, `evaluation_results.csv`, `comparison_report.md`)

---

## 3. Bugs Confirmed and Their Root Causes

Every issue flagged in `google_pilot_comparison_audit.md` was verified directly against the source code:

1. **Bug A — Wrong-street exact-match blind spot (`evaluator.py`):**
   - `_is_false_exact_claim` checked `case.reference.expected_housenumber and not hn_matches`, but **never checked** `expected_street_tokens` or missing street identity.
   - `CaseEvaluationRow.top_is_exact` copied `display_cand.is_exact` verbatim even when the candidate failed street/house-number verification.
   - `CaseEvaluationRow` did not export `house_number_match` separately from `street_match` and `exact_house_street_match`.
   - `building_match` evaluated `street_tokens_ok or locality_tokens_ok`, allowing a wrong-street building anywhere in the same Lagos district bounding box (such as `mag_02` house #16 on a different Magodo street) to be counted as `building_match=True`.

2. **Bug B — Inconsistent / broken summary metric denominators (`evaluator.py`, `models.py`, `runner.py`):**
   - `summarize_endpoint_rows` summed `entrance_gate_match` across **all `valid_rows`** while dividing by **`len(ent_eligible_rows)`** (only `expected_precision_tier == "entrance"`), allowing `entrance_gate_rate_pct` to exceed `100%` whenever verified entrances appeared on buildings/landmarks.
   - `street_match_rate_pct`, `building_match_rate_pct`, and `neighbourhood_match_rate_pct` divided by `len(valid_rows)` rather than their respective eligible populations—including cases like `mag_06` (`expected_street_tokens=[]`) in the street denominator and counting landmark `ikj_04` as a street match.
   - `ProviderEndpointSummary` did not expose overall `resolved_count` / `resolution_rate_pct` separately or `street_eligible`, `building_eligible`, and `neighbourhood_eligible`.

3. **Bug C — Essentials Place Details `mainText` fallback overwritten (`google_adapter.py`):**
   - Under the strictly Essentials-only FieldMask (`id,formattedAddress,location,addressComponents,types`), `displayName` is omitted to avoid `Place Details Pro` billing (`$17/1k`).
   - `places_details` set `name = formatted.split(",")[0].strip()` (e.g., `"Obafemi Awolowo Way"` for Ikeja City Mall), which was non-empty and not equal to `formatted_address`.
   - Consequently, the post-hoc guard in `places_autocomplete_and_details` (`if top_ac.name and (not cand.name or cand.name == cand.formatted_address):`) never fired, discarding Autocomplete's `"Ikeja City Mall"` `mainText`.

4. **Bug D — Navigation-point count dropped prior to serialization (`models.py`, `evaluator.py`):**
   - `google_adapter.py` parsed `navigation_point_count = len(nav_points)` onto `EvalCandidate` in memory, but `CaseEvaluationRow` had no `top_navigation_point_count` (or `top_entrance_count`) field, so neither JSON nor CSV recorded how many navigation points Geocoding v4 returned.

---

## 4. Files Changed and Why

Only isolated evaluation-harness files were modified (zero production, frontend, Firebase Auth, ground-truth, or pilot output files touched):

| File | Purpose of Change |
|---|---|
| `backend/app/services/search/eval/models.py` | Added `house_number_match`, `top_entrance_count`, and `top_navigation_point_count` to `CaseEvaluationRow`; added `resolved_count`, `resolution_rate_pct`, `street_eligible`, `building_eligible`, `neighbourhood_eligible`, and `cases_with_navigation_points` to `ProviderEndpointSummary`. |
| `backend/app/services/search/eval/evaluator.py` | Added explicit eligibility helpers (`_is_exact_house_eligible`, `_is_street_eligible`, `_is_building_eligible`, `_is_entrance_eligible`, `_is_neighbourhood_eligible`) and `METRIC_DENOMINATORS` documentation; hardened `_is_false_exact_claim` and `top_is_exact` against wrong/missing street and house-number claims; tightened `building_match` to require target identity; aligned every summary numerator with its exact eligible denominator; exported integer `top_navigation_point_count` and `top_entrance_count` on every row. |
| `backend/app/services/search/eval/google_adapter.py` | Added optional `fallback_name` parameter to `places_details`, passed Autocomplete's `top_ac.name` (`mainText`) from `places_autocomplete_and_details`, preserved the strictly Essentials-only FieldMask (`id,formattedAddress,location,addressComponents,types`), and stopped standalone `places_details` from slicing a road segment out of `formattedAddress` as a landmark name. |
| `backend/app/services/search/eval/runner.py` | Included `metric_denominators` in JSON output and updated Markdown summary table columns to display eligible denominators (`street_eligible`, `building_eligible`, `neighbourhood_eligible`), overall `Resolved`, and `Nav Points` counts. |
| `backend/app/tests/test_provider_evaluation.py` | Added 4 comprehensive offline regression test suites covering Repairs A, B, C, and D using `httpx.MockTransport` only. |

---

## 5. Explanation of Each Scoring Correction

### A. Wrong-Street & House-Number Exact-Match Classification
- **Separate observable signals:** `CaseEvaluationRow` now exports `house_number_match`, `street_match`, and `exact_house_street_match` independently.
- **Strict exact house+street requirement:** `exact_house_street_match` requires **all** of: exact-house eligibility (`expected_housenumber` + non-empty `expected_street_tokens`), geographic relevance, `house_number_match=True`, `street_tokens_ok=True`, non-empty street info (`has_street_info=True`), building/entrance precision, non-partial, non-approximate, and coordinate-backed (not suggestion-only).
- **Wrong/missing street prevents exact classification:** `_is_false_exact_claim` now returns `True` when a provider claims `is_exact=True` despite mismatched/missing street tokens (`expected_street_tokens and not street_matches`) or missing street info on a numbered address (`expected_housenumber and not has_street_info`). `CaseEvaluationRow.top_is_exact` is set to `bool(display_cand.is_exact and not violation)`, so wrong-street or wrong-house results are **never** classified as `top_is_exact=True`.
- **Preserving legitimate building matches without forcing results unresolved:** Wrong-street candidates inside the district remain `resolved=True` and `geographically_relevant=True` (not hidden as unresolved), while `building_match` requires `target_identity_ok` (`street_tokens_ok` when `expected_street_tokens` is set, else `locality_tokens_ok`). Thus a wrong-house building on the **correct** street preserves `street_match=True` and `building_match=True`, while a building on the **wrong** street scores `house_number_match=True`, `street_match=False`, `building_match=False`, `exact_house_street_match=False`, `top_is_exact=False`, and `false_exact_violation=True`.

### B. Summary Metric Denominators (Documented in `evaluator.METRIC_DENOMINATORS`)

| Metric | Numerator Population | Denominator | Max Rate | Zero-Eligible Behavior |
|---|---|---|---|---|
| `successful_queries` / `failed_queries` | `status == "ok"` / `!= "ok"` across all rows | `total_cases` | `100.0%` | `0` |
| `resolution_rate_pct` | `resolved == True` in `valid_rows` | `valid_cases` | `100.0%` | `0.0%` |
| `geographic_relevance_rate_pct` | `geographically_relevant == True` in `valid_rows` | `valid_cases` | `100.0%` | `0.0%` |
| `unresolved_rate_pct` | `unresolved == True` in `valid_rows` | `valid_cases` | `100.0%` | `0.0%` |
| `exact_house_street_rate_pct` | `exact_house_street_match == True` in `hn_eligible_rows` | `exact_house_street_eligible` (`expected_housenumber is not None` and non-empty `expected_street_tokens`) | `100.0%` | `0.0%` |
| `street_match_rate_pct` | `street_match == True` in `street_eligible_rows` | `street_eligible` (`expected_precision_tier in {"exact_house", "street"}` and non-empty `expected_street_tokens`) | `100.0%` | `0.0%` |
| `building_match_rate_pct` | `building_match == True` in `building_eligible_rows` | `building_eligible` (`expected_precision_tier in {"exact_house", "building"}`) | `100.0%` | `0.0%` |
| `entrance_gate_rate_pct` | `entrance_gate_match == True` in `ent_eligible_rows` | `entrance_eligible` (`expected_precision_tier == "entrance"`) | `100.0%` | `0.0%` |
| `neighbourhood_match_rate_pct` | `neighbourhood_match == True` in `nbhd_eligible_rows` | `neighbourhood_eligible` (`expected_precision_tier == "neighbourhood"`) | `100.0%` | `0.0%` |
| `spelling_recovery_rate_pct` | `spelling_recovered == True` in `spelling_rows` | `spelling_cases` (`is_spelling_variant == True` in `valid_rows`) | `100.0%` | `0.0%` |
| `false_positive_rate_pct` | `false_positive == True` across all rows | `total_cases` | `100.0%` | `0.0%` |
| `cases_with_navigation_points` | Count of `valid_rows` with `top_navigation_point_count > 0` | Count (separate from `entrance_gate_rate_pct`) | `valid_cases` | `0` |

### C. Ikeja City Mall `mainText` Fallback (Essentials-Only Preserved)
- `PLACES_DETAILS_ESSENTIALS_FIELDMASK` remains strictly `"id,formattedAddress,location,addressComponents,types"` (zero Pro fields, zero cost increase).
- `places_autocomplete_and_details` passes `fallback_name=top_ac.name` into `places_details`, which prioritizes: (1) Details `displayName` if present, (2) Autocomplete `fallback_name` (`structuredFormat.mainText`), (3) factual `"{hn} {street}"` for numbered addresses, (4) `street` for `route`/`intersection` types, and (5) full `formattedAddress` otherwise—never slicing a road line to fabricate a landmark name.

### D. Navigation-Point Count Export
- Every `CaseEvaluationRow` (including negative controls and unresolved rows) now exports non-negative integers `top_navigation_point_count` (`0` when absent) and `top_entrance_count` (`0` when absent or `manual_pin`).
- Both JSON (`rows[*].top_navigation_point_count`) and CSV (`top_navigation_point_count` column) serialize the field consistently.
- Navigation points remain strictly distinct from verified entrances: returning `1` or `3` `navigationPoints` with `0` `entrances` leaves `top_provider_verified_entrance=False`, `top_entrance_count=0`, and `top_precision="building"`.

---

## 6. Regression Tests Added (`backend/app/tests/test_provider_evaluation.py`)

1. **`test_wrong_street_and_house_number_exact_match_classification`** — tests all 5 required cases: (1) correct house + correct street, (2) correct house + wrong street (`mag_02`), (3) wrong house + correct street, (4) missing street info, (5a/5b) missing house-number info (both exact-claim violation and honest street-precision fallback).
2. **`test_summary_metric_denominators_mixed_types_cap_and_zero_eligible`** — tests mixed addresses, bare street, landmark, neighbourhood, gate, and negative control; proves verified entrances on non-gate cases (`mag_01`, `ikj_04`) cannot push `entrance_gate_rate_pct` above `100.0%`; proves zero-eligible subsets safely yield `0.0%` for all inapplicable metrics.
3. **`test_google_places_essentials_preserves_autocomplete_main_text_for_ikeja_city_mall`** — tests `ikj_04` with mocked Autocomplete + Essentials-only Place Details (no `displayName`/`primaryType`); proves `cand.name == "Ikeja City Mall"`, `building_match=True`, strictly Essentials FieldMask, and no invented landmark name on standalone `places_details`.
4. **`test_navigation_point_count_export_zero_one_multiple_and_entrance_distinction`** — tests `0`, `1`, `3`, and `2` navigation points (with `0` and `1` entrances); verifies JSON + CSV consistency, `cases_with_navigation_points == 3`, and strict separation between navigation points and verified entrances.

---

## 7. Offline Test Results

Both test runs executed inside a network-isolated local sandbox with mocked `httpx.MockTransport` calls only:

1. **Evaluation test suite:**
   - Command: `PYTHONPATH=/Users/curacel/Documents/Rydr/BusRide/backend pytest /Users/curacel/Documents/Rydr/BusRide/backend/app/tests/test_provider_evaluation.py -v`
   - Result: **`10 passed, 0 failed, 0 skipped`** (`0.96s`; 7 pre-existing Starlette/Pydantic deprecation warnings)
2. **Full backend test suite:**
   - Command: `PYTHONPATH=/Users/curacel/Documents/Rydr/BusRide/backend pytest /Users/curacel/Documents/Rydr/BusRide/backend/app/tests -v`
   - Result: **`74 passed, 0 failed, 1 skipped`** (`18.77s`; the 1 skip is the pre-existing optional `geoalchemy2` test in `test_geopoint_ddl.py`; 0 unrelated failures)
- **Live network requests attempted by tests:** **None (`0`)**.

---

## 8. Confirmations

- **No live API requests were sent:** Confirmed. Zero requests were sent to Google, Mapbox, Photon, Nominatim, or OpenRouteService.
- **No production, Firebase Auth, ground-truth, existing pilot, or deployment files were changed:** Confirmed. Production search (`backend/app/services/search/geocoding.py`, `search.py`), frontend code, Firebase Auth files, database migrations, Railway config, `.env` files, `lagos_40_ground_truth.json`, and existing pilot outputs (`pilot_google_v4/`, `pilot_google_places/`, `lagos_provider_eval/`) remain completely untouched. Nothing was committed, pushed, or deployed.

---

## 9. Remaining Limitations

1. **Prior pilot artifacts reflect pre-repair schema/scoring:** Existing files in `pilot_google_v4/`, `pilot_google_places/`, and `lagos_provider_eval/` were deliberately left untouched per task rules; new fields (`house_number_match`, `top_navigation_point_count`, `top_entrance_count`, eligible denominators) will appear in future evaluation runs.
2. **Ground-truth road-name aliases unchanged:** Because `lagos_40_ground_truth.json` was deliberately kept unmodified, `mag_05` still expects only the literal token `["cmd"]` (not expanded `"centre for management development"`).
3. **Top-1-only Place Details lookup:** `places_autocomplete_and_details` fetches Place Details only for Autocomplete prediction #1, so Top-3/Top-5 recall on misspelled queries (e.g., whether `mag_02` appeared at rank #2 or #3) is still not measured.
4. **Google Geocoding v4 `structureType` vs. v3 `location_type`:** `_classify_google_precision` still checks v3 `location_type == "ROOFTOP"` for POI exactness, so v4 `structureType="GROUNDS"` (e.g., `ikj_04` shopping mall grounds) conservatively marks `is_exact=False` (safe against false-exact claims).
5. **Licensing remains an independent blocker:** Google Maps Platform Section 3.2.3 non-Google-map restrictions with Rydr's MapLibre + OpenFreeMap stack remain unresolved outside this harness repair.

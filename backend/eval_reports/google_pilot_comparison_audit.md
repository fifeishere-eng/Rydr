# Rydr — Google Places Pilot 2 vs. Google Geocoding v4 Case-Level Audit

- **Audit Date (UTC):** `2026-12-11`
- **Scope:** 10-case Lagos pilot (`mag_01`–`mag_06`, `ikj_01`–`ikj_04`; 2 of 8 zones: `magodo_shangisha`, `ikeja_gra`; 0 negative controls)
- **Evaluated Artifacts (read-only, unmodified):**
  - Pilot 1 (Geocoding API v4 `SearchDestinations`): `backend/eval_reports/pilot_google_v4/` (`2026-12-11T20:46:27Z`, 10 HTTP requests)
  - Pilot 2 (Places API (New) Autocomplete + Essentials Place Details): `backend/eval_reports/pilot_google_places/` (`2026-12-11T20:55:23Z`, 20 HTTP requests / 10 sessions)
- **Data-Integrity Confirmation:** `raw_commercial_provider_text_persisted: false` on both pilots. Zero raw Google response text, coordinates, formatted addresses, or `place_id` values appear in the source reports or in this audit.

---

## 1. Executive Summary

Both Google endpoints operated cleanly on the Google Maps Demo Key (`10/10` HTTP `200 OK`, zero auth or rate-limit errors, `$0.00` actual spend under the Demo Key's 100 req/day per-API cap), but they behaved very differently as passenger search engines:

- **Google Geocoding API v4 (`SearchDestinations`)** resolved **5/10** queries (`50%` unresolved) because the endpoint intentionally supports only discrete physical destinations (`street_address`, `premise`, `subpremise`, `establishment`, `point_of_interest`) and returns empty `destinations: []` payloads for bare streets, neighbourhoods, informal gate text, and un-corrected typos. However, on clean numbered residential addresses it was sharp: **3/3** (`mag_01`, `ikj_01`, `ikj_02`) matched exact house + street as `BUILDING`.
- **Google Places API (New) Autocomplete + Place Details (Essentials)** achieved **10/10 (`100%`) API success, `10/10` suggestion availability, and `10/10` coordinate resolution** inside the expected Lagos district bounding box (`p50 = 1,104 ms`, `p95 = 1,305 ms`), cutting unresolved cases from `5` to `0`.
- **Critical caveat — `10/10` "geographically relevant" is NOT `10/10` genuine destination accuracy:**
  - **6/10** cases are confirmed genuine matches (`mag_01`, `ikj_01`, `ikj_02` exact house + street; `mag_03`, `ikj_03` exact streets; `mag_06` neighbourhood).
  - **2/10** cases are likely genuine matches whose verification is blocked by evaluator/adapter defects and redaction (`ikj_04` shopping mall whose `mainText` was dropped by an adapter bug; `mag_05` house/plot `12` whose street lacked the literal substring `"cmd"`).
  - **1/10** (`mag_04`) resolved to a **`bus_stop`** rather than a verified estate gate/entrance and lacked `"magodo"` in its Essentials address text.
  - **1/10** (`mag_02`, `"16 Senator Akinolasukanmi, Magodo"`) is a **high-risk probable wrong-street match**: Places returned a house #`16` `premise` inside the Magodo bounding box whose street did **not** contain `"olasunkanmi"`, even though Google's own canonical entry for that street *does* contain `"olasunkanmi"` (proven by `mag_01`). The evaluator failed to flag this as a `false_exact_violation` or `false_positive`.
- **Entrances and navigation points:** Zero provider-verified entrances (`0/10`) were returned by either endpoint (including on Ikeja City Mall and Magodo Gate), and the evaluator currently fails to persist `navigation_point_count` from Geocoding v4.
- **No production recommendation:** Production integration of Google is **not** recommended at this stage. Both remaining accuracy/evaluator defects (including `mag_02` wrong-street safety risk and unverified coverage across the other 6 Lagos zones + negative controls) and **Google Maps Platform Terms of Service Section 3.2.3** (prohibiting rendering raw Google Geocoding/Places REST results on Rydr's MapLibre + OpenFreeMap renderer outside the EEA) require independent review first.

---

## 2. Four-Stage Funnel: API Success vs. Actual Address Accuracy

Separating transport success from real passenger-navigation accuracy exposes where headline metrics can mislead:

| Funnel Stage | Pilot 1: Geocoding v4 (`SearchDestinations`) | Pilot 2: Places Autocomplete + Details (Essentials) |
|---|---:|---:|
| **1. API / Transport Success (`HTTP 200`, `status="ok"`)** | **10 / 10** (10 reqs; `p50 731 ms`, `p95 1,913 ms`) | **10 / 10** (20 reqs / 10 sessions; `p50 1,104 ms`, `p95 1,305 ms`) |
| **2. Autocomplete Suggestion Availability (`>= 1` candidate)** | N/A (single-step; `>= 1` destination on **5 / 10**) | **10 / 10** (31 total predictions: 1–5 per case; 29 relevant, 2 excluded) |
| **3. Place Details / Coordinate Resolution (`resolved=True`, inside zone bbox)** | **5 / 10** (5 empty `destinations: []`) | **10 / 10** (all 10 top predictions fetched Details with coordinates in zone bbox) |
| **4. Verified Genuine Destination Accuracy (right target, not merely nearby)** | **4 / 10 confirmed** (`mag_01`, `ikj_01`, `ikj_02`, `ikj_04`) + **1 likely-right unverified** (`mag_05`) + **5 unresolved** | **6 / 10 confirmed** (`mag_01`, `mag_03`, `mag_06`, `ikj_01`, `ikj_02`, `ikj_03`) + **2 likely-right unverified** (`mag_05`, `ikj_04`) + **1 type mismatch / uncertain** (`mag_04`) + **1 probable wrong street** (`mag_02`) |

---

## 3. Side-by-Side Case Comparison (All 10 Cases)

| Case ID | Query & Expected Target | Pilot 1: Geocoding v4 Precision & Signals | Pilot 2: Places Autocomplete + Details Precision & Signals | Genuine Expected Destination vs. Merely Nearby? |
|---|---|---|---|---|
| **`mag_01`** | `16 Senator Akin Olasunkanmi Street, Magodo Phase 2`<br>*Expected:* Exact house `16`, street `olasunkanmi`, Magodo Phase 2 | **Exact house + street** (`building`, `exact=True`, `BUILDING`, `1/1` cand, 1,509 ms) | **Exact house + street** (`building`, `exact=True`, `premise`, `1/1` cand, 1,305 ms) | **Confirmed genuine match on both.** Both matched house `16`, street token `olasunkanmi`, and Magodo bbox. |
| **`mag_02`** | `16 Senator Akinolasukanmi, Magodo` *(typo of `mag_01`)*<br>*Expected:* Exact house `16`, street `olasunkanmi`, Magodo Phase 2 | **Unresolved** (`0/0` cands, `destinations: []`, 774 ms) | **Building (wrong/unmatched street)** (`building`, `exact=True`, `premise`, `3/3` cands, `street_match=False`, `exact_house_street=False`, `spelling_recovered=False`, 1,151 ms) | **Probable WRONG STREET (merely nearby in Magodo).** House `16` matched (proven by `top_is_exact=True` + `false_exact_violation=False`), yet `"olasunkanmi"` was absent despite Google's own canonical record containing `"olasunkanmi"` in `mag_01`. |
| **`mag_03`** | `Emmanuel Keshi Street, Magodo Phase 2`<br>*Expected:* Street (`emmanuel`, `keshi`), Magodo Phase 2 | **Unresolved** (`0/0` cands, bare route unsupported by v4, 757 ms) | **Street** (`street`, `exact=False`, `route`, `1/1` cand, `street_match=True`, 1,182 ms) | **Confirmed genuine street match on Places** (unresolved on v4 by endpoint design). |
| **`mag_04`** | `Magodo GRA Phase 2 Gate, Lagos`<br>*Expected:* Entrance/gate (`magodo`), Magodo Phase 2 | **Unresolved** (`0/0` cands, 641 ms) | **Bus stop** (`bus_stop`, `exact=True`, `bus_stop`, `1/1` cand, `street_match=False`, `entrance_gate=False`, 1,070 ms) | **Uncertain / type mismatch (possibly adjacent bus stop).** Places returned a `bus_stop` inside Magodo bbox without `"magodo"` in its parsed address fields and without verified entrance metadata; cannot confirm it is the actual estate gate. |
| **`mag_05`** | `Plot 12, CMD Road, Shangisha, Magodo`<br>*Expected:* Plot/house `12`, street `cmd`, Shangisha/Magodo | **Building** (`building`, `exact=True`, `POINT`, `1/1` cand, `street_match=False`, `exact_house_street=False`, 1,913 ms) | **Building** (`building`, `exact=True`, `premise`, `5/5` cands, `street_match=False`, `exact_house_street=False`, 1,121 ms) | **Likely genuine match with road-name alias, but unverified.** Both endpoints matched house `12` (`false_exact_violation=False`) inside Magodo/Shangisha bbox without the abbreviation `"cmd"` (likely expanded as `"Centre for Management Development Rd"` or `"Ikosi Rd"`, or another #12 street in Shangisha). |
| **`mag_06`** | `Shangisha, Magodo, Lagos`<br>*Expected:* Neighbourhood, Shangisha/Magodo | **Unresolved** (`0/0` cands, locality unsupported by v4, 591 ms) | **Neighbourhood** (`neighbourhood`, `exact=False`, `administrative_area_level_3`, **`3/5` relevant, `2` excluded**, `neighbourhood_match=True`, 1,028 ms) | **Confirmed genuine neighbourhood match on Places** (unresolved on v4 by endpoint design). Two secondary Autocomplete suggestions were properly excluded as non-Lagos/off-locality. |
| **`ikj_01`** | `5 Allen Avenue, Ikeja`<br>*Expected:* Exact house `5`, street `allen`, Ikeja | **Exact house + street** (`building`, `exact=True`, `BUILDING`, `1/1` cand, 707 ms) | **Exact house + street** (`building`, `exact=True`, `premise`, `5/5` cands, 1,050 ms) | **Confirmed genuine match on both.** |
| **`ikj_02`** | `24 Isaac John Street, GRA Ikeja`<br>*Expected:* Exact house `24`, street `isaac`/`john`, Ikeja GRA | **Exact house + street** (`building`, `exact=True`, `BUILDING`, `1/1` cand, 731 ms) | **Exact house + street** (`building`, `exact=True`, `premise`, `2/2` cands, 1,051 ms) | **Confirmed genuine match on both.** |
| **`ikj_03`** | `Allen Avnue, Ikeja` *(typo of `ikj_01`)*<br>*Expected:* Street (`allen`), Ikeja | **Unresolved** (`0/0` cands, typo + bare route, 1,091 ms) | **Street** (`street`, `exact=False`, `route`, `5/5` cands, `street_match=True`, **`spelling_recovered=True`**, 1,104 ms) | **Confirmed genuine street match & spelling recovery on Places** (unresolved on v4). |
| **`ikj_04`** | `Ikeja City Mall, Alausa, Ikeja`<br>*Expected:* Landmark/building (`ikeja`, `city`, `mall`), Alausa/Ikeja | **Landmark / Building** (`building`, `exact=False`, `GROUNDS`, `1/1` cand, `street_match=True`, `building_match=True`, 648 ms) | **Landmark / Building** (`building`, `exact=True`, `shopping_mall`, `4/4` cands, **`street_match=False`**, `building_match=True`, 1,248 ms) | **Confirmed on v4; almost certainly genuine on Places (`shopping_mall` in Alausa/Ikeja),** where `street_match=False` was caused by an adapter bug dropping Autocomplete's `mainText` (`google_adapter.py:508`) after `displayName` was removed from the Essentials FieldMask. |

---

## 4. Accuracy Findings

### 4.1 Where Places Outperformed Geocoding v4
- **Complete query-type coverage:** Places Autocomplete + Details resolved all 5 query categories that Geocoding v4 returned empty (`destinations: []`) for: bare streets (`mag_03`, `ikj_03`), neighbourhoods (`mag_06`), informal gates (`mag_04` via nearby bus stop), and fuzzy/misspelled input (`mag_02`, `ikj_03`).
- **Identical clean house-number performance:** On the three clean numbered residential addresses (`mag_01`, `ikj_01`, `ikj_02`), both endpoints scored `3/3` exact house + street matches inside the expected zones, with `mag_01` solving a Magodo residential address that Rydr's OSM baseline failed.
- **Tighter tail latency:** Although Places makes 2 sequential HTTP calls per query (Autocomplete + Details), its `p95` latency (`1,305 ms`) was lower than Geocoding v4's (`1,913 ms`), while median latency was higher (`1,104 ms` vs. `731 ms`).

### 4.2 Genuine Destination vs. "Merely Geographically Nearby" Risks
1. **`mag_02` (High-severity wrong-street risk):**
   - In `evaluator.py:148`, `_is_false_exact_claim` flags any exact candidate whose house number disagrees with `expected_housenumber`. Because `mag_02` recorded `top_is_exact=True` and `false_exact_violation=False` with `expected_housenumber="16"`, Google's #1 Places result **did have house number `16`** and was a `premise` inside the `6.6 km × 6.6 km` Magodo/Shangisha bounding box.
   - Yet `street_match` was `False`, proving the substring `"olasunkanmi"` was absent from `name`, `formattedAddress`, and `street`. Because `mag_01` proved Google's canonical Places record for that street **does** contain `"olasunkanmi"`, the #1 Autocomplete match for `mag_02` was almost certainly **house #16 on a different street in Magodo**.
   - In a passenger navigation app, directing an unfamiliar Lagos commuter to house #16 on the wrong street—labelled `exact`—is a safety-critical defect.
2. **`ikj_04` (Adapter defect mimicking a mismatch):**
   - When `displayName` was removed from `PLACES_DETAILS_ESSENTIALS_FIELDMASK` to avoid `Place Details Pro` billing (`$17/1k`), `places_details` populated `cand.name = formatted.split(",")[0]` (the street line, e.g., `"Obafemi Awolowo Way"`).
   - Because `cand.name` was non-empty and differed from the full `formattedAddress`, the fallback guard at `google_adapter.py:508` (`if top_ac.name and (not cand.name or cand.name == cand.formatted_address):`) **never executed**, discarding Autocomplete's `"Ikeja City Mall"` `mainText`. That stripped `"city"` and `"mall"` from `haystack` and caused `street_match` to flip from `True` (in v4) to `False` (in Places), even though `top_raw_location_type="shopping_mall"` confirms a mall in Alausa, Ikeja was matched.
3. **`mag_04` (Bus stop substituted for estate gate):**
   - Google Places resolved `"Magodo GRA Phase 2 Gate, Lagos"` to `top_raw_location_type="bus_stop"` (`top_precision="bus_stop"`, `top_is_exact=True`) with `street_match=False` (`"magodo"` not present in parsed Essentials address text—also potentially affected by the `google_adapter.py:508` `mainText` drop). Without unredacted inspection, we cannot confirm whether this bus stop sits directly at the Magodo Phase 2 gate or elsewhere inside Shangisha/Kosofe.
4. **`mag_05` (Consistent road-name token mismatch across both endpoints):**
   - Both v4 (`POINT`) and Places (`premise`) resolved a #12 building inside Magodo/Shangisha (`hn_matches=True`, `false_exact_violation=False`), yet both missed `expected_street_tokens=["cmd"]`. This strongly suggests Google stores `"CMD Road"` under its full or alternate name (e.g., `"Centre for Management Development Road"` or `"Ikosi Road"`), though an adjacent #12 premise cannot be ruled out from redacted output.

### 4.3 Investigation of the Two Excluded Irrelevant Suggestions (`mag_06`)
- Across all 10 cases in Pilot 2, **all 2 excluded suggestions occurred on a single query: `mag_06` (`"Shangisha, Magodo, Lagos"`)**, which returned `total_candidates=5`, `relevant_candidates=3`, `excluded_irrelevant_candidates=2`.
- In `google_adapter.py:502-522`, candidate #1 is the coordinate-backed Place Details object (which passed the Magodo bbox check as `neighbourhood` / `administrative_area_level_3`), while candidates #2–#5 are **coordinate-less secondary Autocomplete predictions** appended for relevance auditing.
- Because `mag_06` has `expected_locality_tokens=["shangisha", "magodo", "kosofe", "ketu"]` and `expected_street_tokens=[]`, `_is_candidate_geographically_relevant` (`evaluator.py:101-127`) rejects a coordinate-less suggestion **only if** it either (a) mentions a non-Lagos city/country in `_NON_LAGOS_RED_FLAGS` (`abuja`, `ibadan`, `kano`, etc.), or (b) contains **none** of `shangisha`, `magodo`, `kosofe`, `ketu`, or `lagos`.
- Root cause: `places_autocomplete` sends `includedRegionCodes: ["ng"]` (country-wide Nigeria) with a **soft `locationBias` circle** rather than a hard `locationRestriction` rectangle, so Google occasionally pads predictions #2–#5 on broad area names with out-of-state or neighboring Ogun State (Isheri/Berger border) suggestions. The evaluator rightly filtered those 2 secondary predictions out of `relevant_candidates`, and candidate #1 remained a relevant Magodo/Shangisha neighbourhood match.

---

## 5. Spelling Recovery Findings

Pilot 2 recovered **1 of 2 (`50.0%`)** spelling-variation cases (compared with **0/2** on Geocoding v4):

| Case ID | Typo Query | Geocoding v4 | Places Autocomplete + Details | Root Cause of Divergence |
|---|---|---|---|---|
| **`ikj_03`** | `Allen Avnue, Ikeja` (single omitted letter in common word `"Avenue"`, bare street) | Unresolved (`0` cands) | **Recovered (`spelling_recovered=True`, `street_match=True`, `route`)** | Places Autocomplete natively fuzzy-matched the single-character omission `"Avnue"` → `"Allen Avenue"` and supports `route` predictions. |
| **`mag_02`** | `16 Senator Akinolasukanmi, Magodo` (missing space + missing `"n"` fusing two Yoruba/Nigerian proper nouns: `Akin` + `Olasunkanmi` → `Akinolasukanmi`) | Unresolved (`0` cands) | **Not recovered (`spelling_recovered=False`, `street_match=False`; returned `premise` #16 on another street)** | Fusing two proper-name tokens without whitespace plus dropping `"n"` defeated Google Autocomplete's top-1 ranking. Instead of splitting `Akinolasukanmi` into `Akin Olasunkanmi`, Google's top prediction locked onto `16` + a different street in Magodo (`total_candidates=3`; whether the true street ranked #2 or #3 is unknown because Place Details was fetched only for prediction #1). |

**Product takeaway:** Even Google Places Autocomplete struggled with merged Nigerian proper-noun street typos (`Akinolasukanmi`), whereas Rydr's local Lagos address normalizer (`address_normalizer.py`) explicitly targets local spelling/spacing variants before querying geocoders.

---

## 6. Entrance & Navigation-Point Findings

1. **Neither pilot returned a single provider-verified entrance (`0/10` on both endpoints):**
   - **Geocoding v4 (`SearchDestinations`):** Requested `destinations.entrances` and `destinations.navigationPoints`, yet `top_provider_verified_entrance` was `False` and `top_precision` was `"building"` (never `"entrance"`) on all 5 resolved destinations—mathematically proving `len(entrances) == 0` on all 5 Lagos buildings/complexes (including `ikj_04`, Ikeja City Mall) and `0` on the 5 empty responses.
   - **Places Autocomplete + Details (Essentials):** Under our Essentials FieldMask (`id,formattedAddress,location,addressComponents,types`), Places API (New) **does not return structured entrances or navigation points at all** (`entrance_count=0`, `navigation_point_count=0`). Its only entrance classification path in `google_adapter.py` is the name-string regex `_GATE_NAME_RE`, which (a) is not a structured entrance coordinate, (b) does not match `"Phase 2 Gate"` (only `main gate`, `first/second gate`, `estate gate`, `gate \d+`, `entrance`), and (c) can be bypassed when `google_adapter.py:508` drops `top_ac.name`.
2. **Evaluator blind spot on `navigationPoints`:**
   - `google_adapter.py:833` extracts `navigation_point_count = len(nav_points)` onto `EvalCandidate` for Geocoding v4, but `_classify_google_precision` ignores `navigation_point_count`, and `CaseEvaluationRow` (`models.py:113-151`) **never writes `entrance_count` or `navigation_point_count` to JSON or CSV**.
   - As a result, we **cannot determine from the redacted reports whether Google Geocoding v4 returned routable `navigationPoints`** on `mag_01`, `mag_05`, `ikj_01`, `ikj_02`, or `ikj_04`.

---

## 7. Metric-Quality & Evaluator Consistency Audit

Reviewing `evaluator.py`, `google_adapter.py`, and `models.py` against both pilot outputs identified **seven concrete scoring/metric issues** to fix in the isolated evaluation harness before any full 40-case benchmark:

| # | Issue | Where | Impact Observed in Pilots |
|---|---|---|---|
| 1 | **Wrong-street exact match not flagged** | `evaluator.py:130-150` (`_is_false_exact_claim`) | `_is_false_exact_claim` checks `expected_housenumber` but **never checks `expected_street_tokens`**. On `mag_02`, Places returned house #16 on the wrong street with `top_is_exact=True` and still received `false_exact_violation=False` and `false_positive=False`. |
| 2 | **`building_match` ignores street mismatch** | `evaluator.py:267-272` | Uses `street_tokens_ok or locality_tokens_ok`, so **any** building anywhere in the district bbox counts as `building_match=True` even on the wrong street (`mag_02` inflated `building_matches` to `6/10`). |
| 3 | **Essentials `mainText` drop bug** | `google_adapter.py:508` | Because `places_details` sets `cand.name = formatted.split(",")[0]` (non-empty and `!= formatted_address`), Autocomplete's `mainText` (`"Ikeja City Mall"`) was overwritten/lost, falsely causing `ikj_04` to score `street_match=False` in Pilot 2. |
| 4 | **Broken `entrance_gate_rate_pct` denominator** | `evaluator.py:393-395, 413, 460` | Numerator sums `entrance_gate_match` across **all `valid_rows` (`10`)**, while denominator counts only `expected_precision_tier == "entrance"` (`1`). If entrances appeared on 2 buildings/malls, the metric would exceed `100%`. |
| 5 | **Mixed denominators across columns** | `evaluator.py:451-471` | `exact_house_street` (`/5`), `entrance_gate` (`/1`), and `spelling_recovered` (`/2`) divide by eligible subsets, whereas `street` (`/10`), `building` (`/10`), and `neighbourhood` (`/10`) divide by all `valid_cases` (`10`)—including `mag_06`, which has `expected_street_tokens=[]` and can never match `street`. Also `ikj_04` puts mall name words into `expected_street_tokens`. |
| 6 | **Undocumented `navigation_point_count`** | `models.py:113-151`, `google_adapter.py:105` | `navigation_point_count` is parsed in memory on Geocoding v4 but discarded before serialization, leaving navigation-point coverage invisible in reports. |
| 7 | **Top-1-only Details + mixed candidate counts** | `google_adapter.py:502, 519-522` | Place Details is fetched only for Autocomplete prediction #1, while predictions #2–#5 (without coordinates) are merged into `total_candidates`/`relevant_candidates`. Cannot distinguish Top-1 precision from Top-3 recall (relevant to `mag_02`). |

---

## 8. Limitations & Unresolved Questions

1. **Small, skewed sample (10 of 40 cases):** `--max-cases 10` tested only **2 of 8 Lagos zones** (`magodo_shangisha`, `ikeja_gra`), **0 bus-stop cases** with verified Rydr coordinates (`ikj_05`, `vi_05`, `yab_04`, `sur_04`, `fes_03`, `iko_04`), and **0 negative controls** (`neg_01`, `neg_02`). False-positive rejection on nonexistent addresses has **not** been tested yet on Google.
2. **Coordinate accuracy beyond district bounding boxes:** None of the 10 pilot cases carry independently verified residential point coordinates (`coord_source: district_bbox_only_no_invented_point`), so exact meter-level rooftop accuracy of `mag_01`, `mag_05`, `ikj_01`, `ikj_02`, and `ikj_04` is unverified.
3. **Unresolved content questions due to strict redaction:**
   - Whether `mag_05`'s returned street is `"Centre for Management Development Rd"` (genuine alias) vs. a different street #12 in Shangisha.
   - Whether `mag_02`'s #2 or #3 Autocomplete suggestion contained the real `16 Senator Akin Olasunkanmi Street`.
   - Whether `mag_04`'s returned `bus_stop` sits right outside Magodo GRA Phase 2 Gate or elsewhere in Shangisha/Kosofe.
   - Whether Google Geocoding v4 returned routable `navigationPoints` on any of the 5 resolved Lagos destinations.
   - What exact two places were excluded on `mag_06`.
4. **Google Maps Platform licensing blocker (unresolved):** Standard Terms Section 3.2.3 prohibits displaying raw Google Places or Geocoding REST results on or alongside Rydr's existing **MapLibre + OpenFreeMap** map outside the EEA (including Lagos, Nigeria). The only officially documented global exception—Google's prebuilt **Places UI Kit**—does not authorize custom MapLibre pin plotting from raw REST payloads.

---

## 9. Recommendation for the Next Evaluation Stage

**Do NOT move Google into production integration yet.** Both the technical evaluation and the MapLibre licensing constraint remain unresolved. Recommended controlled next steps (in order):

1. **Fix the isolated evaluation harness first (offline, zero API requests):**
   - Fix `google_adapter.py:508` so Autocomplete's `mainText` is preserved when Essentials Place Details omits `displayName`.
   - Harden `evaluator.py` so wrong-street exact matches (`mag_02`) trigger `false_exact_violation` and do not inflate `building_match`.
   - Align metric denominators cleanly (fix `entrance_gate` numerator/denominator mismatch; separate street-eligible vs. landmark/neighbourhood tiers) and export boolean/count flags `top_entrance_count` and `top_navigation_point_count` (non-PII integers, zero raw provider content) to `CaseEvaluationRow`.
   - Add road-name alias tokens where officially known (e.g., `"centre for management development"` alongside `"cmd"` on `mag_05`) only after independent map/OSM verification—never from Google outputs.
2. **Run a controlled Mapbox no-cost pilot on the same 10 cases** (`searchbox_suggest_and_retrieve` + `temporary_geocoding_v6`) so Google, Mapbox, and Rydr's OSM baseline can be compared head-to-head across the exact same cases before spending quota on a 40-case run.
3. **Include the 2 negative controls (`neg_01`, `neg_02`) and remaining 6 Lagos zones** (Victoria Island, Lekki, Yaba/Akoka, Surulere, Festac, Ikoyi—including curated Rydr bus-stop references with verified coordinates) in the next evaluation batch once the scorer fixes are verified offline.
4. **Conduct an independent licensing & architecture review before any commercial provider integration:** Decide whether Rydr will (a) stay OSM/MapLibre-native (e.g., self-hosted Photon/Pelias or an OSM-licensed commercial geocoder), (b) evaluate Google's documented **Places UI Kit** within its exact widget terms, or (c) evaluate switching map rendering if raw Google/Mapbox REST results are ever required in production.

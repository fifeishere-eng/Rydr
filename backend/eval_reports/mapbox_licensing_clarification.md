# Rydr — Mapbox Licensing Clarification Document

**Project:** Rydr (Public Transportation Discovery, Journey Planning & Passenger Navigation — Lagos, Nigeria)  
**Document Purpose:** Pre-pilot and pre-integration licensing clarification brief for Mapbox Legal / Sales, grounded in the completed technical review of Rydr's isolated provider-evaluation harness (`mapbox_adapter.py`, `runner.py`, `evaluator.py`, `safeguards.py`) and existing frontend/backend architecture.  
**Status:** Read-only pre-pilot compliance review — **no Mapbox API requests have been executed**, no credentials have been accessed, and production search remains unchanged.  
**Evidentiary Standard:** Statements below distinguish between (a) rules directly verified from official Mapbox documentation and legal pages and (b) contractual interpretations or edge cases that are **not** settled by public documentation and are explicitly marked **Requires written confirmation from Mapbox.**

### Official Mapbox Reference Sources
- [Mapbox Terms of Service](https://www.mapbox.com/legal/tos)
- [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms)
- [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/)
- [Mapbox Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/)
- [Mapbox Pricing](https://www.mapbox.com/pricing/)

---

## 1. Executive Context & Architectural Summary

Rydr is a passenger-centred, safety-aware public transportation journey planner and live passenger navigation application for Lagos, Nigeria.

### Existing Rydr Architecture (Unchanged)
- **Frontend:** Expo + React Native + TypeScript (web & mobile)
- **Map Renderer & Basemap:** MapLibre GL JS `5.1.1` (`frontend/src/components/map/mapStyles.ts`) rendering **OpenFreeMap Liberty** vector tiles (`https://tiles.openfreemap.org/styles/liberty`, OSM/OpenMapTiles attribution) — **not** Mapbox GL or Mapbox map tiles
- **Backend:** FastAPI (Python), Neon PostgreSQL with PostGIS, Upstash Redis
- **Current Production Search:** OpenStreetMap-based Photon / Nominatim composite geocoder (`backend/app/services/search/geocoding.py`)
- **Routing & Navigation:** Rydr curated Lagos transit graph + OpenRouteService (primary) and OSRM Foot (fallback) for road-following walking legs; device GPS tracks passenger progress (not commercial vehicle fleet telemetry)
- **User-Saved Data:** Authenticated users persist Saved Places, Recent Destinations, and Search History in PostgreSQL (with local-to-cloud reconciliation across sessions)

### Proposed Isolated Evaluation Pilot (Not Yet Executed)
- **Adapter:** `backend/app/services/search/eval/mapbox_adapter.py` (strictly backend-only, isolated from production search and MapLibre)
- **Endpoints Implemented & Exposed in `runner.py`:**
  1. **Search Box API Suggest + Retrieve (`searchbox_suggest_and_retrieve`):**
     - `GET https://api.mapbox.com/search/searchbox/v1/suggest` (UUIDv4 `session_token`, `country=NG`, `proximity=3.3792,6.5244`, `bbox=2.65,6.20,4.35,6.75`, `language=en`, `limit=5`)
     - `GET https://api.mapbox.com/search/searchbox/v1/retrieve/{mapbox_id}` (same UUIDv4 `session_token`, `language=en`)
  2. **Search Box API Forward Search (`searchbox_forward`):**
     - `GET https://api.mapbox.com/search/searchbox/v1/forward` (`country=NG`, `proximity=3.3792,6.5244`, `bbox=2.65,6.20,4.35,6.75`, `language=en`, `limit=5`)
  3. **Temporary Geocoding API v6 (`temporary_geocoding_v6`):**
     - `GET https://api.mapbox.com/search/geocode/v6/forward` (`permanent=false`, `autocomplete=false`, `country=NG`, `proximity=3.3792,6.5244`, `bbox=2.65,6.20,4.35,6.75`, `language=en`, `limit=5`)
- **Initial Pilot Volume (`--max-cases 10`, cases `mag_01`–`ikj_04`):**
  - `temporary_geocoding_v6`: up to **10 HTTP requests** (0 sessions)
  - `searchbox_forward`: up to **10 HTTP requests** (0 sessions)
  - `searchbox_suggest_and_retrieve`: **10–20 HTTP requests** across **10 sessions**
  - All 3 suites combined: up to **40 HTTP requests** total, rate-paced (`>= 0.35s` between calls) behind a hard `ProviderBudgetGuard`
- **Data Handling in Pilot:** All raw Mapbox JSON payloads, coordinates, place names, formatted addresses, `mapbox_id`s, and `routable_points` coordinates exist strictly in RAM during scoring and are discarded immediately (`allow_raw_provider_text=False`). No Mapbox data is written to PostgreSQL, Redis, or any map UI.

---

## 2. Quick-Reference Blocking Matrix

Evaluation-pilot clearance (**Q1–Q3**) and production-integration clearance (**Q4–Q7**, plus production non-map/audio-first flows under **Q3**) are **separate approval gates**. Clearing the evaluation pilot does **not** authorize production deployment, and production-only constraints do not automatically decide whether a limited internal pilot is permitted.

| # | Clarification Topic | Approval Gate / Blocking Impact |
|---|---|---|
| **Q1** | Small, automated, internal evaluation comparing Mapbox vs. Google & OSM | **Evaluation pilot gate** — blocks executing the automated CLI evaluation pilot |
| **Q2** | Retaining derived evaluation metrics, match classifications, latency & provider classification labels in internal reports | **Evaluation pilot gate** — blocks persisting pilot report fields until permitted categories are confirmed |
| **Q3** | Using Temporary Geocoding v6 (`permanent=false`) in a headless evaluation without displaying results on a map (plus production non-map/audio-first flows) | **Both gates** — blocks headless pilot execution (`temporary_geocoding_v6`) and blocks production non-map/audio-first workflows separately |
| **Q4** | Restrictions on Search Box and Geocoding v6 results when the application renders with MapLibre + OpenFreeMap | **Production renderer gate** — blocks production integration *(also informs whether a pilot is commercially worthwhile)* |
| **Q5** | Commercial or enterprise licensing arrangement permitting Mapbox search results on Rydr's MapLibre + OpenFreeMap renderer | **Production commercial licensing gate** — blocks production integration *(strategic go/no-go gate)* |
| **Q6** | Licensing arrangement permitting persistence of user-selected destinations & coordinates (Saved Places, Recent Destinations, Search History) | **Production persistent-storage gate** — blocks production destination storage |
| **Q7** | Additional licensing requirements for a transport, routing, passenger-navigation & attribution architecture | **Production transport/routing/navigation/attribution gate** — blocks production integration |

---

## 3. Detailed Clarification Questions for Mapbox

---

### Question 1: Is a small, automated, internal evaluation comparing Mapbox against Google and OSM permitted?

#### Relevant Mapbox documentation or terms
- **Official sources to review:** [Mapbox Terms of Service](https://www.mapbox.com/legal/tos) and [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms).
- **What is verified vs. unverified:**
  - Mapbox's Terms of Service and Product Terms govern acceptable use, restrictions on unauthorized scraping/data extraction, and restrictions on using Mapbox services or outputs in connection with competing mapping or geocoding products.
  - However, the exact scope and wording of any current clause in Mapbox's standard self-serve Terms of Service or Product Terms as applied to a small (10–40 query), non-public, automated internal vendor-selection test comparing Mapbox against Google Maps Platform and OpenStreetMap could not be independently verified verbatim from the public terms pages. **Requires written confirmation from Mapbox.**
  - Likewise, whether Mapbox's standard terms permit storing internal comparative evaluation artifacts in a private engineering repository (with zero public publication or redistribution) is not explicitly resolved by public API documentation. **Requires written confirmation from Mapbox.**

#### What the existing Rydr architecture proposes
- An isolated backend CLI evaluation harness (`backend/app/services/search/eval/runner.py`) executing a fixed **10-case pilot** (and potentially up to **40 Lagos addresses** later) via `httpx` with polite pacing (`>= 0.35s` minimum interval) and hard request caps (`10–40` total requests for the pilot).
- The runner evaluates Mapbox internally alongside Google Maps Platform and Rydr's existing OpenStreetMap (Photon/Nominatim) baseline strictly to inform an internal vendor-selection decision for Lagos residential address coverage — **not** to publish external benchmarks, **not** to scrape or enrich an OSM/Rydr database, and **not** to build or train a competing geocoding product.

#### Exact clarification required from Mapbox
1. Under Mapbox's current standard [Terms of Service](https://www.mapbox.com/legal/tos) and [Product Terms](https://www.mapbox.com/legal/product-terms), is an **internal, non-public, automated evaluation of 10–40 fixed Lagos queries** comparing Mapbox Search Box API and Temporary Geocoding API v6 against Google Maps Platform and OpenStreetMap permitted solely for internal vendor selection?
2. Does this proposed internal evaluation require **prior written permission** or a **separate evaluation agreement** from Mapbox before any requests are sent?
3. Are there any restrictions on retaining internal comparison artifacts inside Rydr's **private engineering repository** strictly for internal engineering and procurement review (with no external publication)?

#### Blocking impact
- **Blocks evaluation pilot.** Do not execute the automated CLI evaluation script against live Mapbox endpoints until Mapbox confirms in writing whether the proposed internal comparative evaluation is permitted under standard terms or requires an evaluation authorization. *(Production integration is a separate approval gate.)*

---

### Question 2: May derived evaluation metrics, match classifications, latency measurements and provider classification labels be retained in internal reports?

#### Relevant Mapbox documentation or terms
- **Official sources:** [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), [Mapbox Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/), [Mapbox Terms of Service](https://www.mapbox.com/legal/tos), and [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms).
- **What official documentation establishes:**
  - Under the [Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), **Temporary Geocoding (`permanent=false`, the default)** is restricted to immediate, session-based use; storing or caching temporary geocoding results in a database or local storage for future use is prohibited.
  - Under the [Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/), all data returned by Search Box API endpoints (`/suggest`, `/retrieve`, `/forward`) is restricted to **temporary use only** and may not be persistently stored or cached unless authorized under separate commercial terms.
- **What is not explicitly resolved by public documentation:**
  - Public documentation does **not** explicitly specify whether non-raw, derived evaluation outputs (such as per-query match booleans, aggregate accuracy/latency tables, provider classification labels like `feature_type:accuracy`, or scalar distance-error measurements) are permitted to be written to internal evaluation files or treated as prohibited storage/derived output under Temporary terms. We do not assume these categories are automatically permitted or automatically prohibited. **Requires written confirmation from Mapbox.**

#### What the existing Rydr architecture proposes
Under default non-persistent settings (`allow_raw_provider_text=False` in `runner.py` and `safeguards.py`), Rydr's evaluation pipeline distinguishes five explicit data categories:

1. **Raw Mapbox response data (NOT persisted):** Raw JSON payloads, coordinates (`latitude`, `longitude`, `routable_points` coordinates), place names, formatted addresses, structured street/house components, and `mapbox_id`s are processed strictly in RAM and discarded immediately after scoring; `top_match_summary` writes only a redacted placeholder string (`[mapbox ephemeral <precision> — raw text omitted per provider non-storage terms]`).
2. **Derived per-query match classifications and scoring booleans (currently written to local JSON/CSV):** `resolved`, `geographically_relevant`, `house_number_match`, `exact_house_street_match`, `street_match`, `building_match`, `entrance_gate_match`, `neighbourhood_match`, `spelling_recovered`, `false_positive`, `unresolved`, `false_exact_violation`, normalized `top_precision`, `top_is_exact`, `top_provider_verified_entrance`, and integer counts (`total_candidates`, `relevant_candidates`, `excluded_irrelevant_candidates`, `top_entrance_count`, `top_navigation_point_count`).
3. **Aggregate accuracy and latency statistics (currently written to local JSON/Markdown):** Per-endpoint summary rates, `p50` / `p95` latency (`latency_ms`), HTTP status counts, `request_count`, `session_count`, and list-rate cost estimates.
4. **Provider-specific classification labels (currently written to local JSON/CSV):** `top_raw_location_type`, formatted as `"{feature_type}:{accuracy}"` (for example, `"address:rooftop"` or `"poi:point"`), copied from Mapbox's `properties.feature_type` and `properties.coordinates.accuracy`.
5. **Scalar distance measurements (currently written to local JSON/CSV when verified coordinates exist):** `distance_to_verified_ref_meters` computed in memory between Mapbox's returned coordinate and Rydr's curated bus-stop reference point. *(Always `null` across all 10 initial pilot cases `mag_01`–`ikj_04`, which use district bounding boxes only; populated only on the 5 curated-stop cases if the full 40-case dataset is run.)*

#### Exact clarification required from Mapbox
1. Across categories **(1)–(5)** above, please confirm explicitly **which categories may be retained** in internal evaluation reports (`evaluation_results.json`, `evaluation_results.csv`, `comparison_report.md`) when raw Mapbox responses (category 1) are never stored.
2. Specifically, may Rydr retain per-query scoring booleans (category 2), provider-specific classification labels such as `top_raw_location_type` (category 4), and scalar distance measurements such as `distance_to_verified_ref_meters` (category 5), or must some or all of those fields be omitted/redacted?
3. If per-query derived fields are restricted, is **aggregate-only retention** (category 3 only — summary accuracy percentages and `p50`/`p95` latency) acceptable?
4. Does any **mandatory retention window or deletion deadline** apply to internal evaluation reports after the vendor evaluation concludes?

#### Blocking impact
- **Blocks evaluation pilot.** Directly governs which fields `runner.py` is permitted to serialize to disk before running any live Mapbox pilot queries.

---

### Question 3: Can temporary Geocoding v6 results be used in a headless internal evaluation without displaying them on a map?

#### Relevant Mapbox documentation or terms
- **Official sources:** [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), [Mapbox Terms of Service](https://www.mapbox.com/legal/tos), and [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms).
- **What official documentation establishes:**
  - Mapbox's [Geocoding API Documentation](https://docs.mapbox.com/api/search/geocoding/) states that Geocoding API responses may only be used **in conjunction with a Mapbox map** and that Temporary Geocoding (`permanent=false`) is designed for immediate, on-the-fly session use without storing or caching results.
  - Separately, the official [Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/) includes a section titled **Recommended testing method for entrance data**, which describes testing entrance data via an **offline comparison** — running an existing geocoder's locations and Mapbox entrance points against the same set of test addresses and comparing coordinates against known reference locations to evaluate which point is closer.
- **What is not explicitly resolved by public documentation:**
  - While **Recommended testing method for entrance data** indicates that Mapbox anticipates headless/offline coordinate accuracy testing in at least one documented Geocoding v6 scenario, that section should **not** be read as blanket contractual authorization for Rydr's full automated cross-vendor comparative evaluation (`temporary_geocoding_v6` with `permanent=false` across 10–40 general Lagos address queries) or for headless production use without a map display. **Requires written confirmation from Mapbox.**

#### What the existing Rydr architecture proposes
- **Evaluation pilot (headless backend CLI):**
  - 10–40 fixed Lagos test queries.
  - Automated backend-only execution (`mapbox_adapter.py` / `runner.py`).
  - Temporary Geocoding API v6 (`GET https://api.mapbox.com/search/geocode/v6/forward`) with `permanent=false` and `autocomplete=false`.
  - No map rendering (neither Mapbox nor MapLibre).
  - In-memory processing only.
  - Immediate disposal of raw responses.
  - No persistence of raw coordinates, place names, formatted addresses, or Mapbox IDs.
- **Potential production non-map / audio-first workflows (separate from pilot):**
  - Rydr separates backend address resolution (`GET /search/resolve-address`) from frontend map rendering and includes an **audio-first, phone-down navigation mode** where a passenger may resolve an origin/destination and follow spoken transit and walking instructions without continuously viewing a map screen.

#### Exact clarification required from Mapbox
1. **Evaluation pilot permission:** Does Mapbox permit this exact headless evaluation arrangement — **10–40 fixed Lagos test queries, automated backend-only execution, Temporary Geocoding v6 with `permanent=false`, no map rendering, in-memory processing only, immediate disposal of raw responses, and no persistence of raw coordinates, names, addresses, or Mapbox IDs**?
2. **Production non-map / audio-first permission (separate gate):** In a live production application, may Temporary Geocoding v6 (`permanent=false`) — or Permanent Geocoding v6 (`permanent=true`) — be used in **non-map / audio-first user workflows** where an end user enters an address and follows spoken transit/walking guidance without viewing a Mapbox map?

#### Blocking impact
- **Blocks both evaluation pilot and production integration (via separate gates).** Clarification (1) blocks executing `temporary_geocoding_v6` in the headless evaluation pilot; clarification (2) separately blocks production audio-first / non-map workflows.

---

### Question 4: What restrictions apply to Search Box results when the eventual application uses MapLibre and OpenFreeMap?

#### Relevant Mapbox documentation or terms
- **Official sources:** [Mapbox Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/), [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), [Mapbox Terms of Service](https://www.mapbox.com/legal/tos), and [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms).
- **Endpoint-specific distinctions established vs. unverified:**
  - **Geocoding API v6** ([Geocoding Documentation](https://docs.mapbox.com/api/search/geocoding/)): explicitly documents a requirement to use Geocoding API responses in conjunction with a Mapbox map.
  - **Search Box API** ([Search Box Documentation](https://docs.mapbox.com/api/search/search-box/)): explicitly documents that all returned data is restricted to **temporary use only** (no persistent storage/caching without separate authorization) and is governed by Mapbox's Terms of Service and Product Terms.
  - Because Geocoding v6 and Search Box API are separate APIs with separate documentation and potentially distinct Product Terms clauses, Rydr does **not** assume that every Search Box map-display restriction is identical to every Geocoding v6 restriction, nor that every possible interaction with MapLibre + OpenFreeMap (such as text-only suggestion lists vs. coordinate pin plotting) is governed identically without reviewing the exact binding Product Terms. **Requires written confirmation from Mapbox.**
  - Note on renderer identity: Rydr's frontend uses **MapLibre GL JS 5.1.1** with **OpenFreeMap Liberty** vector tiles (open-source fork + third-party OSM/OpenMapTiles tiles), which is not a Mapbox-hosted map or Mapbox SDK.

#### What the existing Rydr architecture proposes
- Rydr's frontend (`frontend/src/components/map/mapStyles.ts`, `JourneyMap.web.tsx`, `JourneyMap.native.tsx`, `MapPinPickerModal.tsx`) renders all map canvases with **MapLibre GL JS 5.1.1** and **OpenFreeMap Liberty** tiles (`https://tiles.openfreemap.org/styles/liberty`).
- In production, a passenger's address-search flow involves four distinct UI interactions:
  1. Displaying **text-only autocomplete suggestions** in a search dropdown above a screen that contains a MapLibre + OpenFreeMap map.
  2. Plotting a **temporary address-confirmation pin** on MapLibre (`MapPinPickerModal`) so the passenger can confirm or manually refine their exact pickup/drop-off point.
  3. Plotting a **journey-preview destination marker** on MapLibre alongside the multimodal transit + walking itinerary.
  4. Plotting a **live-navigation destination marker** on MapLibre while tracking the passenger's GPS progress.

#### Exact clarification required from Mapbox
1. Please state the exact current contractual restrictions in Mapbox's [Terms of Service](https://www.mapbox.com/legal/tos) and [Product Terms](https://www.mapbox.com/legal/product-terms) governing **Search Box API** (`/suggest`, `/retrieve`, `/forward`) results — and separately **Geocoding API v6** results — when the host application renders maps using **MapLibre GL JS + OpenFreeMap** rather than Mapbox Maps.
2. Specifically, please confirm for **both Search Box API and Geocoding API v6** whether each of the following four UI patterns is permitted, restricted, or prohibited under standard terms:
   - Plotting **temporary address-confirmation pins** on MapLibre + OpenFreeMap;
   - Plotting **journey-preview destination markers** on MapLibre + OpenFreeMap;
   - Plotting **live-navigation destination markers** on MapLibre + OpenFreeMap;
   - Displaying **text-only autocomplete suggestions** in a dropdown above a MapLibre + OpenFreeMap map (without plotting Search Box coordinates on MapLibre, or before pin selection).

#### Blocking impact
- **Blocks production integration.** Does not technically occur during the CLI evaluation pilot (which renders no map), but directly governs whether Mapbox Search Box or Geocoding v6 is compatible with Rydr's existing frontend map stack — and therefore informs whether running the pilot is commercially worthwhile.

---

### Question 5: What licensing arrangement would permit Rydr to use search results with its existing map renderer?

#### Relevant Mapbox documentation or terms
- **Official sources:** [Mapbox Terms of Service](https://www.mapbox.com/legal/tos), [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms), [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), [Mapbox Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/), and [Mapbox Pricing](https://www.mapbox.com/pricing/).
- **What is verified vs. unverified:**
  - Public Geocoding API v6 documentation documents a Mapbox-map display requirement, and public Search Box documentation directs developers with non-standard usage requirements to contact Mapbox Sales.
  - Public documentation does **not** document a self-serve option or published pricing tier permitting Mapbox Search Box API or Geocoding API v6 results to be rendered on MapLibre + OpenFreeMap, nor does it state whether Mapbox Sales offers an enterprise addendum for this architecture. **Requires written confirmation from Mapbox.**

#### What the existing Rydr architecture proposes
- Rydr intentionally built its frontend on **MapLibre GL JS + OpenFreeMap** to keep map rendering open-source, consistent across Expo web and native builds, and cost-predictable for Lagos public transit users.
- Rydr wants to confirm whether it can retain MapLibre + OpenFreeMap while licensing Mapbox search/geocoding commercially, or whether adopting Mapbox search would legally require migrating Rydr's map rendering stack to Mapbox Maps SDK + Mapbox tiles.

#### Exact clarification required from Mapbox
1. Does Mapbox offer a **commercial or enterprise agreement / addendum** that permits displaying **Search Box API** and/or **Geocoding API v6** results on **MapLibre GL JS with OpenFreeMap tiles**?
2. If such an arrangement is available:
   - Which specific endpoints are eligible (**Geocoding API v6** only, or **Search Box API** including POI results as well)?
   - What commercial prerequisites apply (minimum annual commitment, custom per-request/per-session pricing, attribution, and technical restrictions)?
3. If **no** licensing exception is available for MapLibre + OpenFreeMap, please confirm explicitly whether **migrating Rydr's map renderer to Mapbox Maps SDK / Mapbox tiles** (Web + iOS/Android) is contractually required to use Mapbox Geocoding v6 and/or Search Box API in production.

#### Blocking impact
- **Blocks production integration.** Acts as a strategic commercial go/no-go gate for production adoption (separate from pilot-execution approval under Q1–Q3, though commercially relevant before investing further engineering effort).

---

### Question 6: What licensing arrangement would permit Rydr to persist user-selected destinations and their coordinates?

#### Relevant Mapbox documentation or terms
- **Official sources:** [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), [Mapbox Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/), [Mapbox Pricing](https://www.mapbox.com/pricing/), and [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms).
- **What official documentation establishes:**
  - **Temporary Geocoding v6 (`permanent=false`, default):** Documented in the [Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/) as strictly for immediate session-based use; storing or caching returned coordinates in a database or local storage across sessions is prohibited.
  - **Permanent Geocoding v6 (`permanent=true`):** Documented in the [Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/) as permitting permanent storage, caching, and reuse of geocoded coordinates across sessions. Using `permanent=true` requires an **active credit card on file or an enterprise contract** (see [Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/)). Current pricing, tier thresholds, and free-tier availability must be confirmed against the official [Mapbox Pricing](https://www.mapbox.com/pricing/) page or directly with Mapbox Sales at the time of commercial evaluation.
  - **Search Box API (`/suggest`, `/retrieve`, `/forward`):** Documented in the [Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/) as **temporary use only** with no self-serve `permanent=true` mode; developers requiring long-term storage are directed to contact Mapbox Sales or evaluate Geocoding API alternatives.
- **What is not explicitly resolved by public documentation:**
  - Whether a custom **Permanent Search Box** license is offered via Mapbox Sales, whether per-user Saved Places / Recent Destinations / Search History synchronized across devices in PostgreSQL satisfies Permanent Geocoding v6 permitted-use restrictions (including any restrictions on exposing coordinates or storing user-adjusted pins), and whether any temporary local-caching exception exists. **Requires written confirmation from Mapbox.**

#### What the existing Rydr architecture proposes
Rydr's core passenger experience persists user-selected locations in **Neon PostgreSQL** and local device storage (with local-to-cloud reconciliation across sessions and devices):
1. **Saved Places:** User-saved Home, Work, and frequent estates/landmarks (label, formatted address text, `latitude`, `longitude`).
2. **Recent Destinations:** User's recent journey targets stored for rapid one-tap re-planning.
3. **Search History:** User's recent query strings and selected location references.
4. **Cross-Device Synchronization:** Reconciling a signed-in user's locally saved places with their PostgreSQL account record (strictly scoped to that individual user; never pooled into a shared public directory or resold).
5. **Manual Pin Adjustments:** Letting a passenger drag a confirmation pin on the map to their exact estate gate or building entrance and save those user-adjusted coordinates.

#### Exact clarification required from Mapbox
1. Under **Search Box API** temporary terms, confirm whether saving a user-selected Search Box result to **Saved Places**, **Recent Destinations**, or **Search History** in PostgreSQL or local storage is prohibited.
2. Does Mapbox offer a **Permanent Search Box** license through Sales, or must Rydr call **Permanent Geocoding API v6 (`permanent=true`)** for every destination that may be persisted?
3. Under **Permanent Geocoding API v6 (`permanent=true`)**, please confirm:
   - Whether persisting per-user **Saved Places**, **Recent Destinations**, and **Search History** in PostgreSQL with **cross-device synchronization** (strictly isolated per individual end user) is permitted;
   - Whether storing coordinates that originate from a Mapbox result and are then **manually adjusted by the passenger on the map** requires Permanent Geocoding rights;
   - The exact current unit pricing and account/contract requirements (confirmed against [Mapbox Pricing](https://www.mapbox.com/pricing/)).
4. Confirm whether any end-user-specific caching exception exists under Temporary Geocoding v6 (`permanent=false`) or Search Box API, or whether zero cross-session persistence is permitted on temporary endpoints.

#### Blocking impact
- **Blocks production integration.** Does not block the non-persistent evaluation pilot, but directly gates production Saved Places, Recent Destinations, Search History, and cross-device synchronization.

---

### Question 7: Are there additional licensing requirements for a transport and journey-planning application?

#### Relevant Mapbox documentation or terms
- **Official sources:** [Mapbox Terms of Service](https://www.mapbox.com/legal/tos), [Mapbox Product Terms](https://www.mapbox.com/legal/product-terms), [Mapbox Geocoding API v6 Documentation](https://docs.mapbox.com/api/search/geocoding/), and [Mapbox Search Box API Documentation](https://docs.mapbox.com/api/search/search-box/).
- **What official documentation establishes:**
  - Mapbox's Terms of Service and legal documentation include general disclaimers regarding reliance on location/routing outputs for physical movement, limitation of liability, third-party service responsibility, and attribution requirements where Mapbox maps, styles, data, or software are used (see [Mapbox Terms of Service](https://www.mapbox.com/legal/tos)).
- **What is not explicitly resolved by public documentation:**
  - Public Geocoding v6 and Search Box documentation does **not** explicitly confirm whether passing Mapbox-geocoded coordinates as inputs to non-Mapbox routing engines (OpenRouteService, OSRM Foot, and Rydr's proprietary transit graph router) is permitted, whether consumer transit audio-first navigation or trusted-contact label sharing triggers additional restrictions, whether passenger-device GPS tracking is contractually distinct from commercial vehicle-fleet / asset-tracking tiers, or what exact attribution UI is required in an Expo/React Native app using Search Box or Geocoding v6 alone. We do not assume any of these uses are permitted or prohibited without official documentation or written confirmation. **Requires written confirmation from Mapbox.**

#### What the existing Rydr architecture proposes
Rydr is a consumer public-transportation discovery, journey-planning, and live passenger-navigation app with five distinct operational dimensions:

1. **Immediate in-session use of geocoded coordinates as routing inputs:** Passing resolved origin/destination coordinates ephemerally into **OpenRouteService** (primary walking router), **OSRM Foot** (fallback walking router), and **Rydr's own Lagos transit graph router** (Danfo, BRT, Keke, conventional bus, ferry) — without purchasing Mapbox Directions API or Mapbox Navigation SDK.
2. **Persistence of coordinates after the journey:** Retaining destination coordinates after a trip completes (for Recent Destinations, Saved Places, or trip history) vs. discarding them when the session ends (interacts directly with Q6).
3. **Sharing destination labels with trusted contacts:** Optional, passenger-initiated sharing of a manual journey snapshot (route summary, destination label, and last-GPS timestamp via native share sheet / clipboard / messaging) with a trusted contact — with explicit user consent and no continuous server-side live tracking.
4. **GPS data independently generated by Rydr:** Using the passenger's own device GPS (collected independently of Mapbox) inside Rydr's navigation engine to track walking/transit progress, deliver **audio-first turn-by-turn walking guidance**, announce upcoming stops, and emit sustained off-route / unexpected-movement awareness alerts (explicitly disclaimed as **not** an emergency-response or safety-guarantee service).
5. **Passenger navigation vs. commercial vehicle-fleet or asset tracking:** Tracking an individual consumer passenger's own phone during a public-transit trip — **not** commercial vehicle telemetry, fleet dispatch, or enterprise asset tracking.

#### Exact clarification required from Mapbox
1. **Immediate routing inputs:** Does Mapbox permit passing coordinates returned by **Geocoding API v6** or **Search Box API** as immediate, in-session origin/destination inputs to **OpenRouteService**, **OSRM Foot**, and **Rydr's Lagos transit graph router**?
2. **Post-journey coordinate persistence:** If coordinates used as routing inputs are discarded at journey end, does Temporary tier suffice for routing input use, whereas retaining them after the journey requires Permanent Geocoding (per Q6)?
3. **Sharing destination labels with trusted contacts:** Does allowing a passenger to manually share a text snapshot containing a destination label derived from Mapbox Search Box or Geocoding v6 with a trusted contact trigger redistribution or temporary-use restrictions?
4. **Independently generated GPS & audio-first passenger navigation:** Are there any additional Product Terms, prohibited-use restrictions, or mandatory end-user safety/physical-movement disclaimers required for a consumer public-transit app using independently generated device GPS for audio-first guidance and off-route awareness alerts?
5. **Passenger navigation vs. fleet/asset tracking:** Confirm that consumer passenger-device GPS tracking during public-transport trips does **not** require commercial fleet-management, vehicle-navigation, or asset-tracking licensing tiers.
6. **Attribution requirements:** Specify the exact required visible attribution (logo, copyright text, legal links, and placement) for an **Expo / React Native (iOS, Android, and Web)** application using Search Box API and/or Geocoding API v6, including in audio-first or non-map views.

#### Blocking impact
- **Blocks production integration.** Does not block the isolated headless evaluation pilot (which does not invoke OpenRouteService, OSRM, Rydr's transit router, device GPS tracking, audio navigation, or trusted-contact sharing), but every item above must be confirmed in writing before production integration.

---

## 4. Recommended Decision Sequence

Keep the **evaluation pilot gate** and **production integration gate** strictly separate:

1. **Gate 1 — Evaluation Pilot Approval (`Q1`, `Q2`, `Q3` [pilot portion]):**
   - Request written confirmation from Mapbox covering:
     - **(Q1)** Permitted internal, non-public, automated evaluation of 10–40 fixed Lagos queries comparing Mapbox against Google and OSM (and private repository storage of internal artifacts);
     - **(Q2)** Which of the five data categories — specifically per-query scoring booleans, aggregate statistics, `top_raw_location_type`, and `distance_to_verified_ref_meters` — may be retained, and any retention/deletion window;
     - **(Q3)** Headless backend-only execution of Temporary Geocoding v6 (`permanent=false`) with zero map display, in-memory processing only, and immediate disposal of raw responses.
   - Do not execute any live Mapbox pilot commands until Gate 1 is cleared.

2. **Gate 2 — Production Integration & Commercial Viability (`Q3` [production portion], `Q4`, `Q5`, `Q6`, `Q7`):**
   - Confirm in writing with Mapbox Sales / Legal before any production architecture work:
     - **(Q4 & Q5)** Exact Search Box vs. Geocoding v6 restrictions for **MapLibre + OpenFreeMap** (temporary confirmation pins, journey-preview markers, live-navigation markers, text-only dropdown suggestions) and whether an enterprise addendum permits MapLibre + OpenFreeMap or requires migrating to Mapbox Maps;
     - **(Q6)** Required licensing and confirmed current pricing (per [Mapbox Pricing](https://www.mapbox.com/pricing/)) for persisting per-user **Saved Places**, **Recent Destinations**, **Search History**, cross-device sync, and manually refined pins;
     - **(Q7)** Permission to pass geocoded coordinates to **OpenRouteService**, **OSRM Foot**, and **Rydr's Lagos transit router**, trusted-contact destination-label sharing, consumer passenger-navigation terms vs. fleet/asset tracking, and exact Expo mobile/web attribution rules;
     - **(Q3 production)** Non-map / audio-first production workflow permission.
   - **Commercial fast-fail check:** Even before Gate 1 completes, raising **Q4/Q5** and **Q6** with Mapbox Sales early helps verify whether Mapbox is commercially compatible with Rydr's MapLibre + OpenFreeMap and Saved Places architecture — or whether MapLibre-compatible alternatives (such as self-hosted Photon/Pelias on OSM with Lagos address enrichment) should be prioritized instead.

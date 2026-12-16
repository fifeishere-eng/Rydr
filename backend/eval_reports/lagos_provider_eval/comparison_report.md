# Rydr — Lagos Location Provider Evaluation Report

- **Generated (UTC):** `2026-12-11T17:07:48.350990+00:00`
- **Dataset:** `40` cases (`38` valid Lagos cases across `8` zones + `2` negative controls)
- **Commercial raw result persistence:** `False` (non-persistent by default per Google & Mapbox terms)

## 1. Provider & Endpoint Summary

| Provider | Endpoint | Status | Ok / Fail | Exact House+Street | Street | Building | Entrance/Gate | Neighbourhood | Geo Relevant | Spelling Recovery | False Positives | Unresolved | False-Exact | p50 / p95 (ms) | Reqs (Sessions) | Est. Cost (USD) |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `rydr_baseline` | `photon_nominatim_composite` | `partial_errors` | 37/3 | 1/15 (6.7%) | 26/38 (68.4%) | 7/38 (18.4%) | 0/3 (0.0%) | 4/38 (10.5%) | 33/38 (86.8%) | 6/7 (85.7%) | 0/40 (0.0%) | 5/38 (13.2%) | 0 | 937 / 6045 | 40 (0) | $0.0000 ($0.00/1k) |
| `google` | `places_autocomplete_and_details` | `not_configured` | 0/40 | 0/15 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/3 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/7 (0.0%) | 0/40 (0.0%) | 38/38 (100.0%) | 0 | 0 / 0 | 0 (0) | $0.0000 ($5.00/1k) |
| `google` | `geocoding_v3` | `not_configured` | 0/40 | 0/15 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/3 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/7 (0.0%) | 0/40 (0.0%) | 38/38 (100.0%) | 0 | 0 / 0 | 0 (0) | $0.0000 ($5.00/1k) |
| `google` | `geocoding_v4_destinations` | `not_configured` | 0/40 | 0/15 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/3 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/7 (0.0%) | 0/40 (0.0%) | 38/38 (100.0%) | 0 | 0 / 0 | 0 (0) | $0.0000 ($5.00/1k) |
| `mapbox` | `searchbox_suggest_and_retrieve` | `not_configured` | 0/40 | 0/15 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/3 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/7 (0.0%) | 0/40 (0.0%) | 38/38 (100.0%) | 0 | 0 / 0 | 0 (0) | $0.0000 ($11.50/1k) |
| `mapbox` | `searchbox_forward` | `not_configured` | 0/40 | 0/15 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/3 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/7 (0.0%) | 0/40 (0.0%) | 38/38 (100.0%) | 0 | 0 / 0 | 0 (0) | $0.0000 ($5.00/1k) |
| `mapbox` | `temporary_geocoding_v6` | `not_configured` | 0/40 | 0/15 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/3 (0.0%) | 0/38 (0.0%) | 0/38 (0.0%) | 0/7 (0.0%) | 0/40 (0.0%) | 38/38 (100.0%) | 0 | 0 / 0 | 0 (0) | $0.0000 ($0.75/1k) |

## 2. Required Magodo Pair Comparison (`mag_01` & `mag_02`)

| Provider | Endpoint | Case | Query | Status | Precision | Exact? | Street Match | Geo Relevant | Latency (ms) | Summary |
|---|---|---|---|---|---|---|---:|---:|---:|---|
| `rydr_baseline` | `photon_nominatim_composite` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `ok` | `street` | `False` | `False` | `True` | 2944 | CMD Road Magodo GRA Phase 2 |
| `rydr_baseline` | `photon_nominatim_composite` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `ok` | `street` | `False` | `True` | `True` | 1122 | Senator Akin Olasunkanmi St |
| `google` | `places_autocomplete_and_details` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `google` | `places_autocomplete_and_details` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `google` | `geocoding_v3` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `google` | `geocoding_v3` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `google` | `geocoding_v4_destinations` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `google` | `geocoding_v4_destinations` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `mapbox` | `searchbox_suggest_and_retrieve` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `mapbox` | `searchbox_suggest_and_retrieve` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `mapbox` | `searchbox_forward` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `mapbox` | `searchbox_forward` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `mapbox` | `temporary_geocoding_v6` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |
| `mapbox` | `temporary_geocoding_v6` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `not_configured` | `None` | `None` | `False` | `False` | 0 | — |

## 3. Access & Coverage Limitations

### `rydr_baseline:photon_nominatim_composite` (`partial_errors`)
- **Free tier / billing note:** Free public OSM demo endpoints (NOT permitted for production commercial scale); self-hosted Photon requires VM hosting (~$15–$40/mo).
- External address search is temporarily unavailable.
- External address search is temporarily unavailable. You can still search Rydr bus stops or drop a pin on the map.

### `google:places_autocomplete_and_details` (`not_configured`)
- **Free tier / billing note:** Session-terminated Place Details (Essentials) absorbs session Autocomplete calls; 10,000 free/month per SKU.
- GOOGLE_MAPS_API_KEY / GOOGLE_EVAL_API_KEY is not configured in backend environment.
- Credentials not configured in backend environment for google; live requests were skipped safely.

### `google:geocoding_v3` (`not_configured`)
- **Free tier / billing note:** Google Maps Platform Geocoding Essentials free cap: 10,000 requests/month.
- GOOGLE_MAPS_API_KEY / GOOGLE_EVAL_API_KEY is not configured in backend environment.
- Credentials not configured in backend environment for google; live requests were skipped safely.

### `google:geocoding_v4_destinations` (`not_configured`)
- **Free tier / billing note:** Verify account eligibility & SKU tier in Google Cloud Console (Geocoding API v4 Destinations).
- GOOGLE_MAPS_API_KEY / GOOGLE_EVAL_API_KEY is not configured in backend environment.
- Credentials not configured in backend environment for google; live requests were skipped safely.

### `mapbox:searchbox_suggest_and_retrieve` (`not_configured`)
- **Free tier / billing note:** Mapbox Search Box API standard pay-as-you-go (~2,500 free sessions/month, ~$11.50/1k sessions thereafter).
- MAPBOX_ACCESS_TOKEN / MAPBOX_EVAL_ACCESS_TOKEN is not configured in backend environment.
- Credentials not configured in backend environment for mapbox; live requests were skipped safely.

### `mapbox:searchbox_forward` (`not_configured`)
- **Free tier / billing note:** Mapbox Search Box /forward one-off search free tier (verify active account quota in Mapbox dashboard).
- MAPBOX_ACCESS_TOKEN / MAPBOX_EVAL_ACCESS_TOKEN is not configured in backend environment.
- Credentials not configured in backend environment for mapbox; live requests were skipped safely.

### `mapbox:temporary_geocoding_v6` (`not_configured`)
- **Free tier / billing note:** Mapbox Temporary Geocoding v6 (permanent=false): 100,000 free requests/month, ~$0.75/1k thereafter.
- MAPBOX_ACCESS_TOKEN / MAPBOX_EVAL_ACCESS_TOKEN is not configured in backend environment.
- Credentials not configured in backend environment for mapbox; live requests were skipped safely.

## 4. Compliance Considerations

### `rydr_baseline`
- OpenStreetMap ODbL attribution ('© OpenStreetMap contributors') is fully compatible with Rydr's MapLibre + OpenFreeMap stack.
- Public photon.komoot.io (demo server, no SLA) and public nominatim.openstreetmap.org (max 1 req/s, no autocomplete) are NOT suitable for commercial production traffic; self-hosted Photon on a Nigeria/Lagos OSM extract is required for compliant production scale.

### `google`
- CRITICAL — MapLibre incompatibility outside EEA: Google Maps Platform Terms of Service Section 3.2.3 prohibits displaying Google Places or Google Geocoding results on or alongside a non-Google map (such as MapLibre + OpenFreeMap) outside the European Economic Area. Because Rydr serves Lagos, Nigeria, Google geocoding/Places results MUST NOT be rendered on the existing MapLibre map without explicit Google licensing authorization or migrating map display to Google Maps SDK.
- No caching / storage (Section 3.2.3(b)): Do not permanently store Google address text, POI metadata, or coordinates in PostgreSQL/Redis (only Google place_id may be stored indefinitely; limited 30-day coordinate refresh exceptions apply only under Service Specific Terms).
- Credentials & cost hygiene: Keep GOOGLE_MAPS_API_KEY strictly server-side with API restrictions (Places API (New), Geocoding API) and per-day quotas; never ship in Expo frontend; always pair Autocomplete + Place Details with a UUIDv4 sessionToken and minimal Essentials FieldMask.
- Display requirements: Must display required 'Powered by Google' attribution on autocomplete/search lists where Google Places predictions appear.

### `mapbox`
- CRITICAL — Non-Mapbox map restriction: Mapbox Terms of Service require Temporary Geocoding API (permanent=false) and Search Box API results to be used in conjunction with a Mapbox map. Displaying Mapbox Temporary Geocoding or Search Box outputs on MapLibre + OpenFreeMap breaches Mapbox's Terms of Service unless Mapbox basemaps/SDKs or an explicit commercial license are used.
- Temporary vs. Permanent storage: Temporary Geocoding (permanent=false) and Search Box API responses are ephemeral and MUST NOT be stored in PostgreSQL, Redis, or persistent logs. Storing user-confirmed geocoded coordinates requires Mapbox Permanent Geocoding (permanent=true, ~$5.00/1k) or an explicitly permitted commercial license.
- Credentials & cost hygiene: Keep MAPBOX_ACCESS_TOKEN server-side with scoped token permissions and URL/IP/quota controls; never expose secret tokens in Expo frontend; pair Search Box /suggest and /retrieve with a UUIDv4 session_token.

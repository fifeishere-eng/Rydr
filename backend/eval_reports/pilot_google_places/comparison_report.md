# Rydr — Lagos Location Provider Evaluation Report

- **Generated (UTC):** `2026-12-11T20:55:23.472053+00:00`
- **Dataset:** `10` cases (`10` valid Lagos cases across `2` zones + `0` negative controls)
- **Commercial raw result persistence:** `False` (non-persistent by default per Google & Mapbox terms)

## 1. Provider & Endpoint Summary

| Provider | Endpoint | Status | Ok / Fail | Exact House+Street | Street | Building | Entrance/Gate | Neighbourhood | Geo Relevant | Spelling Recovery | False Positives | Unresolved | False-Exact | p50 / p95 (ms) | Reqs (Sessions) | Est. Cost (USD) |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `google` | `places_autocomplete_and_details` | `available` | 10/0 | 3/5 (60.0%) | 5/10 (50.0%) | 6/10 (60.0%) | 0/1 (0.0%) | 1/10 (10.0%) | 10/10 (100.0%) | 1/2 (50.0%) | 0/10 (0.0%) | 0/10 (0.0%) | 0 | 1104 / 1305 | 20 (10) | $0.0500 ($5.00/1k) |

## 2. Required Magodo Pair Comparison (`mag_01` & `mag_02`)

| Provider | Endpoint | Case | Query | Status | Precision | Exact? | Street Match | Geo Relevant | Latency (ms) | Summary |
|---|---|---|---|---|---|---|---:|---:|---:|---|
| `google` | `places_autocomplete_and_details` | `mag_01` | 16 Senator Akin Olasunkanmi Street, Magodo Phase 2 | `ok` | `building` | `True` | `True` | `True` | 1305 | [google ephemeral building — raw text omitted per provider non-storage terms] |
| `google` | `places_autocomplete_and_details` | `mag_02` | 16 Senator Akinolasukanmi, Magodo | `ok` | `building` | `True` | `False` | `True` | 1151 | [google ephemeral building — raw text omitted per provider non-storage terms] |

## 3. Access & Coverage Limitations

### `google:places_autocomplete_and_details` (`available`)
- **Free tier / billing note:** Session-terminated Place Details (Essentials) absorbs session Autocomplete calls; 10,000 free/month per SKU.
- No endpoint availability errors encountered during this run.

## 4. Compliance Considerations

### `rydr_baseline`
- OpenStreetMap ODbL attribution ('© OpenStreetMap contributors') is fully compatible with Rydr's MapLibre + OpenFreeMap stack.
- Public photon.komoot.io (demo server, no SLA) and public nominatim.openstreetmap.org (max 1 req/s, no autocomplete) are NOT suitable for commercial production traffic; self-hosted Photon on a Nigeria/Lagos OSM extract is required for compliant production scale.

### `google`
- CRITICAL — MapLibre incompatibility outside EEA: Google Maps Platform Terms of Service Section 3.2.3 prohibits displaying raw Google Places or Google Geocoding results on or alongside a non-Google map (such as MapLibre + OpenFreeMap) outside the European Economic Area. Because Rydr serves Lagos, Nigeria, raw Google REST geocoding/Places results MUST NOT be rendered on the existing MapLibre map. The only officially documented non-Google-map exception outside the EEA is Google's prebuilt Places UI Kit (Maps Service Specific Terms), which applies to Places UI Kit widgets rather than raw Geocoding/Places REST pin plotting.
- Data retention & caching (Section 3.2.3(a)/(b) & Maps Service Specific Terms): General caching, storing, scraping, or indexing of Google Maps Content (addresses, place names, POI metadata, entrances) is prohibited. Distinguish strictly between: (1) Temporary coordinate caching — Geocoding API and Places API latitude/longitude values may be cached temporarily for up to 30 consecutive calendar days, after which they must be deleted (never refreshed into a permanent shared geospatial database); (2) Narrowly permitted end-user-specific caching exceptions — where Service Specific Terms permit caching for an individual End User's context, that data must remain strictly isolated to that single End User and never pooled across users; (3) Exempt identifiers — Google `place_id` values may be stored indefinitely solely to fetch fresh details dynamically. For this evaluation, Rydr persists ZERO raw Google response text, coordinates, formatted addresses, or place IDs.
- Credentials & cost hygiene: Keep GOOGLE_EVAL_API_KEY / GOOGLE_MAPS_API_KEY strictly server-side (never in Expo frontend); for billed Cloud keys apply API restrictions (Places API (New), Geocoding API) and hard per-day quotas; always pair Autocomplete + Place Details with a UUIDv4 sessionToken and strictly Essentials-only FieldMask (id, formattedAddress, location, addressComponents, types — excluding Pro fields displayName and primaryType).
- Display requirements: Must display required 'Powered by Google' attribution on autocomplete/search lists where Google Places predictions appear.

### `mapbox`
- CRITICAL — Non-Mapbox map restriction: Mapbox Terms of Service require Geocoding API and Search Box API results to be used in conjunction with a Mapbox map (standalone non-map search/autofill inputs are permitted without a map view, still subject to Temporary non-storage rules). No self-serve commercial exception is documented for rendering Mapbox results on MapLibre + OpenFreeMap.
- Temporary vs. Permanent storage: Temporary Geocoding (permanent=false) and all Search Box API responses are strictly ephemeral and MUST NOT be stored or cached in PostgreSQL, Redis, or persistent logs/reports. Storing geocoded coordinates requires Mapbox Permanent Geocoding (permanent=true, ~$5.00/1k, no free tier, card/contract required; Search Box has no permanent mode).
- Credentials & cost hygiene: Keep MAPBOX_EVAL_ACCESS_TOKEN / MAPBOX_ACCESS_TOKEN strictly server-side (never in Expo frontend and never the Default Public Token); note URL restrictions apply only to browser-referer pk. tokens and break server-side httpx requests; pair Search Box /suggest and /retrieve with a UUIDv4 session_token.

"""
Published list-rate cost estimation and Terms-of-Service compliance metadata
for Google Maps Platform, Mapbox, and Rydr's existing Photon/Nominatim stack.

Cost figures reflect publicly documented pay-as-you-go list rates (USD) for
planning comparisons only; actual billing depends on monthly free-tier caps,
volume discounts, field masks, and active enterprise agreements.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List


@dataclass(frozen=True)
class EndpointPricingSpec:
    provider: str
    endpoint: str
    billing_unit: str  # "request" | "session"
    usd_per_1000_units: float
    free_tier_note: str
    pricing_caveat: str


ENDPOINT_PRICING: Dict[str, EndpointPricingSpec] = {
    "rydr_baseline:photon_nominatim_composite": EndpointPricingSpec(
        provider="rydr_baseline",
        endpoint="photon_nominatim_composite",
        billing_unit="request",
        usd_per_1000_units=0.0,
        free_tier_note="Free public OSM demo endpoints (NOT permitted for production commercial scale); self-hosted Photon requires VM hosting (~$15–$40/mo).",
        pricing_caveat="Public photon.komoot.io has no SLA; public nominatim.openstreetmap.org enforces max 1 req/s and prohibits autocomplete.",
    ),
    "google:places_autocomplete_new": EndpointPricingSpec(
        provider="google",
        endpoint="places_autocomplete_new",
        billing_unit="request",
        usd_per_1000_units=2.83,
        free_tier_note="Google Maps Platform Essentials free cap: 10,000 events/month per SKU.",
        pricing_caveat="Unterminated / per-request Autocomplete (New) Essentials list rate ($2.83/1k in 10k–100k tier). Pair with Place Details using a UUIDv4 sessionToken to avoid per-keystroke charges.",
    ),
    "google:places_details_new": EndpointPricingSpec(
        provider="google",
        endpoint="places_details_new",
        billing_unit="request",
        usd_per_1000_units=5.00,
        free_tier_note="Google Maps Platform Essentials free cap: 10,000 events/month per SKU.",
        pricing_caveat="Uses strictly Essentials-only FieldMask (id, formattedAddress, location, addressComponents, types). Adding Pro fields such as displayName or primaryType jumps billing to Place Details Pro ($17/1k; 5k free/mo).",
    ),
    "google:places_autocomplete_and_details": EndpointPricingSpec(
        provider="google",
        endpoint="places_autocomplete_and_details",
        billing_unit="session",
        usd_per_1000_units=5.00,
        free_tier_note="Session-terminated Place Details (Essentials) absorbs session Autocomplete calls; 10,000 free/month per SKU.",
        pricing_caveat="Abandoned sessions (no Place Details call) revert to $2.83/1k per Autocomplete request.",
    ),
    "google:geocoding_v3": EndpointPricingSpec(
        provider="google",
        endpoint="geocoding_v3",
        billing_unit="request",
        usd_per_1000_units=5.00,
        free_tier_note="Google Maps Platform Geocoding Essentials free cap: 10,000 requests/month.",
        pricing_caveat="Standard Geocoding API Essentials list rate ($5.00/1k in 10k–100k tier).",
    ),
    "google:geocoding_v4_destinations": EndpointPricingSpec(
        provider="google",
        endpoint="geocoding_v4_destinations",
        billing_unit="request",
        usd_per_1000_units=5.00,
        free_tier_note="Verify account eligibility & SKU tier in Google Cloud Console (Geocoding API v4 Destinations).",
        pricing_caveat="Estimated at Geocoding base list rate ($5.00/1k); verify actual Destinations/Entrances SKU tier in Google Cloud Billing before scaling.",
    ),
    "mapbox:searchbox_suggest": EndpointPricingSpec(
        provider="mapbox",
        endpoint="searchbox_suggest",
        billing_unit="session",
        usd_per_1000_units=11.50,
        free_tier_note="Mapbox Search Box API session free tier (~2,500 sessions/month on standard pay-as-you-go).",
        pricing_caveat="Standalone /suggest without /retrieve still consumes session allowance; pair /suggest + /retrieve with shared UUIDv4 session_token.",
    ),
    "mapbox:searchbox_retrieve": EndpointPricingSpec(
        provider="mapbox",
        endpoint="searchbox_retrieve",
        billing_unit="session",
        usd_per_1000_units=11.50,
        free_tier_note="Billed as part of Search Box session when sharing session_token with /suggest.",
        pricing_caveat="Mapbox Search Box results are ephemeral (no permanent caching/storage).",
    ),
    "mapbox:searchbox_suggest_and_retrieve": EndpointPricingSpec(
        provider="mapbox",
        endpoint="searchbox_suggest_and_retrieve",
        billing_unit="session",
        usd_per_1000_units=11.50,
        free_tier_note="Mapbox Search Box API standard pay-as-you-go (~2,500 free sessions/month, ~$11.50/1k sessions thereafter).",
        pricing_caveat="One session bundles /suggest keystrokes + 1 /retrieve call via shared UUIDv4 session_token.",
    ),
    "mapbox:searchbox_forward": EndpointPricingSpec(
        provider="mapbox",
        endpoint="searchbox_forward",
        billing_unit="request",
        usd_per_1000_units=5.00,
        free_tier_note="Mapbox Search Box /forward one-off search free tier (verify active account quota in Mapbox dashboard).",
        pricing_caveat="One-off forward search (not session-bundled); non-storable under standard Search Box terms.",
    ),
    "mapbox:temporary_geocoding_v6": EndpointPricingSpec(
        provider="mapbox",
        endpoint="temporary_geocoding_v6",
        billing_unit="request",
        usd_per_1000_units=0.75,
        free_tier_note="Mapbox Temporary Geocoding v6 (permanent=false): 100,000 free requests/month, ~$0.75/1k thereafter.",
        pricing_caveat="Strictly Temporary (permanent=false): coordinates and address records CANNOT be stored or cached. Permanent Geocoding (permanent=true) is ~$5.00/1k.",
    ),
}


COMPLIANCE_MATRIX: Dict[str, List[str]] = {
    "rydr_baseline": [
        "OpenStreetMap ODbL attribution ('© OpenStreetMap contributors') is fully compatible with Rydr's MapLibre + OpenFreeMap stack.",
        "Public photon.komoot.io (demo server, no SLA) and public nominatim.openstreetmap.org (max 1 req/s, no autocomplete) are NOT suitable for commercial production traffic; self-hosted Photon on a Nigeria/Lagos OSM extract is required for compliant production scale.",
    ],
    "google": [
        "CRITICAL — MapLibre incompatibility outside EEA: Google Maps Platform Terms of Service Section 3.2.3 prohibits displaying raw Google Places or Google Geocoding results on or alongside a non-Google map (such as MapLibre + OpenFreeMap) outside the European Economic Area. Because Rydr serves Lagos, Nigeria, raw Google REST geocoding/Places results MUST NOT be rendered on the existing MapLibre map. The only officially documented non-Google-map exception outside the EEA is Google's prebuilt Places UI Kit (Maps Service Specific Terms), which applies to Places UI Kit widgets rather than raw Geocoding/Places REST pin plotting.",
        "Data retention & caching (Section 3.2.3(a)/(b) & Maps Service Specific Terms): General caching, storing, scraping, or indexing of Google Maps Content (addresses, place names, POI metadata, entrances) is prohibited. Distinguish strictly between: (1) Temporary coordinate caching — Geocoding API and Places API latitude/longitude values may be cached temporarily for up to 30 consecutive calendar days, after which they must be deleted (never refreshed into a permanent shared geospatial database); (2) Narrowly permitted end-user-specific caching exceptions — where Service Specific Terms permit caching for an individual End User's context, that data must remain strictly isolated to that single End User and never pooled across users; (3) Exempt identifiers — Google `place_id` values may be stored indefinitely solely to fetch fresh details dynamically. For this evaluation, Rydr persists ZERO raw Google response text, coordinates, formatted addresses, or place IDs.",
        "Credentials & cost hygiene: Keep GOOGLE_EVAL_API_KEY / GOOGLE_MAPS_API_KEY strictly server-side (never in Expo frontend); for billed Cloud keys apply API restrictions (Places API (New), Geocoding API) and hard per-day quotas; always pair Autocomplete + Place Details with a UUIDv4 sessionToken and strictly Essentials-only FieldMask (id, formattedAddress, location, addressComponents, types — excluding Pro fields displayName and primaryType).",
        "Display requirements: Must display required 'Powered by Google' attribution on autocomplete/search lists where Google Places predictions appear.",
    ],
    "mapbox": [
        "CRITICAL — Non-Mapbox map restriction: Mapbox Terms of Service require Geocoding API and Search Box API results to be used in conjunction with a Mapbox map (standalone non-map search/autofill inputs are permitted without a map view, still subject to Temporary non-storage rules). No self-serve commercial exception is documented for rendering Mapbox results on MapLibre + OpenFreeMap.",
        "Temporary vs. Permanent storage: Temporary Geocoding (permanent=false) and all Search Box API responses are strictly ephemeral and MUST NOT be stored or cached in PostgreSQL, Redis, or persistent logs/reports. Storing geocoded coordinates requires Mapbox Permanent Geocoding (permanent=true, ~$5.00/1k, no free tier, card/contract required; Search Box has no permanent mode).",
        "Credentials & cost hygiene: Keep MAPBOX_EVAL_ACCESS_TOKEN / MAPBOX_ACCESS_TOKEN strictly server-side (never in Expo frontend and never the Default Public Token); note URL restrictions apply only to browser-referer pk. tokens and break server-side httpx requests; pair Search Box /suggest and /retrieve with a UUIDv4 session_token.",
    ],
}


def estimate_endpoint_cost(
    provider: str,
    endpoint: str,
    *,
    request_count: int,
    session_count: int,
) -> tuple[float, float, str]:
    """
    Returns (estimated_run_cost_usd, cost_per_1000_queries_usd, free_tier_note).
    """
    key = f"{provider}:{endpoint}"
    spec = ENDPOINT_PRICING.get(key)
    if spec is None:
        return 0.0, 0.0, "Pricing spec unavailable."

    units = session_count if (spec.billing_unit == "session" and session_count > 0) else request_count
    run_cost = round((units / 1000.0) * spec.usd_per_1000_units, 6)
    return run_cost, spec.usd_per_1000_units, spec.free_tier_note

"""
Isolated evaluation suite comparing Google Maps Platform, Mapbox, and Rydr's
existing Photon/Nominatim baseline on Lagos residential address resolution.

IMPORTANT:
- Evaluation-only package. Does NOT replace or alter Rydr's production search provider.
- Never exposes API credentials to the frontend.
- Enforces strict session tokens, request caps, pacing, and non-persistent defaults.
"""

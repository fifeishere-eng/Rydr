# Lagos State Administrative Boundary (Admin-1)

This directory contains the authoritative **Lagos State (ADM1)** boundary geometry used by Rydr's shared service-area validator (`app/services/service_area.py`).

## Provenance

| Field | Value |
|---|---|
| Service area ID | `lagos_state_adm1` |
| Administrative unit | Lagos State, Nigeria (`ADM1`, ISO 3166-2: `NG-LA`) |
| Dataset provider | geoBoundaries (`gbOpen`, William & Mary geoLab) |
| Upstream source | GRID3 Nigeria State Boundaries (year represented: `2022`) |
| geoBoundaries Boundary ID | `NGA-ADM1-27671186` (`shapeID`: `27671186B19119389308001`) |
| API metadata URL | `https://www.geoboundaries.org/api/current/gbOpen/NGA/ADM1/` |
| Download URL | `https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/NGA/ADM1/geoBoundaries-NGA-ADM1.geojson` |
| Source data update date | `2023-02-26` (`Sun Feb 26 12:26:14 2023`) |
| geoBoundaries build date | `Nov 02, 2026` |
| Upstream NGA ADM1 SHA-256 | `8ee6ff535c6b56ff...` (full hash stored in `metadata.upstream_sha256` inside `lagos_state_adm1.geojson`) |
| Licence | **Creative Commons Attribution 4.0 International (CC BY 4.0)** |
| Coordinate Reference System | `EPSG:4326` / `urn:ogc:def:crs:OGC:1.3:CRS84` (WGS84, GeoJSON RFC 7946 `longitude, latitude` axis order) |
| Buffer applied | `0 m` (strict unmodified administrative polygon; no buffer into Ogun State or neighbouring areas) |
| Geometry | Single `Polygon` (727 vertices), extracted unmodified from the `NG-LA` feature |

## Attribution

Boundary geometry © GRID3 Nigeria State Boundaries, distributed via geoBoundaries (William & Mary geoLab), licensed under Creative Commons Attribution 4.0 International (CC BY 4.0).

## Policy Notes

- Geographic service-area eligibility (inside Lagos State Admin-1) is strictly separated from transit network coverage (whether a mapped stop or route exists nearby).
- Do not modify the polygon vertices or add silent buffers into Ogun State.

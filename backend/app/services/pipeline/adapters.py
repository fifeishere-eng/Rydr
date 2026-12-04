from abc import ABC, abstractmethod
from typing import List, Dict, Any, Union
import csv
import io
import json
import zipfile


EXTERNAL_PROVIDER_CATALOG: List[Dict[str, Any]] = [
    {
        "code": "rydr_curated_lagos_v1",
        "name": "Rydr Curated Lagos Corridor Baseline",
        "source_type": "curated",
        "license": "Internal / Proprietary",
        "attribution": "Rydr Transit Data Team (Curated Baseline Estimates)",
        "access_method": "local_seed_pipeline",
        "url": None,
        "coverage_area": "Lagos State (24 Major Hubs across Mainland, Island, Ikorodu, Alimosho, Eti-Osa, Amuwo-Odofin)",
        "refresh_policy": "manual_verification_cycle",
        "status": "active",
        "notes": "Baseline curated corridors with explicitly labelled estimated fares and travel times; not exhaustive street-level coverage.",
    },
    {
        "code": "osm_lagos_transit",
        "name": "OpenStreetMap Lagos Public Transport",
        "source_type": "osm",
        "license": "ODbL 1.0",
        "attribution": "© OpenStreetMap contributors",
        "access_method": "overpass_api_or_geofabrik_extract",
        "url": "https://www.openstreetmap.org",
        "coverage_area": "Lagos State (major BRT lanes, terminals, partial bus stops)",
        "refresh_policy": "weekly_extract",
        "status": "ready_adapter_offline",
        "notes": "Requires ODbL attribution and share-alike for derivative databases. Incomplete for informal Danfo/Keke schedules and fares.",
    },
    {
        "code": "lagos_ferries_gtfs",
        "name": "Lagos Water Transport / Ferries Open GTFS",
        "source_type": "gtfs",
        "license": "CC BY 4.0",
        "attribution": "Public Tech Studio / Lagos Water Transport GTFS",
        "access_method": "gtfs_zip_import",
        "url": "https://lagosferries.com",
        "coverage_area": "Lagos Waterways (Ferry Terminals)",
        "refresh_policy": "periodic_gtfs_release",
        "status": "ready_for_feed_upload",
        "notes": "Standard GTFSAdapter implemented and verified; upload official GTFS zip via /api/v1/admin/graph/import.",
    },
    {
        "code": "lamata_brt_gtfs",
        "name": "LAMATA Regulated BRT & Bus Network",
        "source_type": "gtfs",
        "license": "Agency Data-Sharing Agreement Required",
        "attribution": "Lagos Metropolitan Area Transport Authority (LAMATA)",
        "access_method": "official_gtfs_partner_feed",
        "url": "https://www.lamata-ng.com",
        "coverage_area": "Lagos BRT & Regulated Bus Corridors",
        "refresh_policy": "agency_release",
        "status": "pending_credentials",
        "notes": "Official scheduled GTFS feed requires formal agency access. GTFSAdapter is ready when authorized feed is supplied.",
    },
    {
        "code": "shuttlers_partner_api",
        "name": "Shuttlers Scheduled Bus Pooling",
        "source_type": "api",
        "license": "Commercial Partner API Agreement Required",
        "attribution": "Shuttlers Mobility",
        "access_method": "partner_rest_api",
        "url": "https://shuttlers.ng",
        "coverage_area": "Lagos Corporate & Commuter Bus Corridors",
        "refresh_policy": "scheduled_sync",
        "status": "pending_credentials",
        "notes": "No unrestricted public scraping permitted. Requires Shuttlers partner API credentials.",
    },
    {
        "code": "faster_ng_partner",
        "name": "Faster.ng Transit Intelligence",
        "source_type": "api",
        "license": "Commercial Agreement Required",
        "attribution": "Faster.ng",
        "access_method": "partner_api_or_export",
        "url": "https://faster.ng",
        "coverage_area": "Lagos & Nigerian Cities",
        "refresh_policy": "partner_sync",
        "status": "pending_credentials",
        "notes": "Proprietary transit directory; do not scrape. Requires formal licensing/API agreement.",
    },
    {
        "code": "google_maps_platform",
        "name": "Google Maps Platform (Places & Geocoding)",
        "source_type": "api",
        "license": "Google Maps Platform Terms of Service (Strict Caching & Attribution Rules)",
        "attribution": "Powered by Google",
        "access_method": "places_and_geocoding_api",
        "url": "https://developers.google.com/maps",
        "coverage_area": "Nigeria-wide Geocoding & Place Search (not a complete Danfo/Keke network)",
        "refresh_policy": "on_demand_non_cached",
        "status": "pending_credentials",
        "notes": "Used strictly for place search/geocoding when GOOGLE_MAPS_API_KEY is configured; subject to Google caching restrictions.",
    },
]


def _empty_payload() -> Dict[str, List[Dict[str, Any]]]:
    return {
        "operators": [],
        "modes": [],
        "calendars": [],
        "stops": [],
        "routes": [],
        "route_stops": [],
        "edges": [],
        "fares": [],
        "frequencies": [],
    }


class BaseImportAdapter(ABC):
    import_method: str = "unknown"

    @abstractmethod
    def parse(self, file_content: Union[str, bytes, Dict[str, str]]) -> Dict[str, List[Dict[str, Any]]]:
        """
        Parses raw source input into canonical transit dictionaries:
        {
            "operators": [...],
            "modes": [...],
            "calendars": [...],
            "stops": [{"id": ..., "name": ..., "lat": ..., "lng": ..., "aliases": [...], ...}],
            "routes": [{"id": ..., "name": ..., "transport_type": ..., ...}],
            "route_stops": [{"route_id": ..., "bus_stop_id": ..., "stop_sequence": ...}],
            "edges": [{"origin_stop_id": ..., "dest_stop_id": ..., "route_id": ..., "transport_type": ..., "distance_meters": ..., "base_duration": ..., "base_cost": ...}],
            "fares": [...],
            "frequencies": [...],
        }
        """
        pass


class CustomJSONAdapter(BaseImportAdapter):
    import_method = "json"

    def parse(self, file_content: Union[str, bytes, Dict[str, str]]) -> Dict[str, List[Dict[str, Any]]]:
        if isinstance(file_content, bytes):
            file_content = file_content.decode("utf-8")
        data = json.loads(file_content) if isinstance(file_content, str) else file_content
        payload = _empty_payload()
        for key in payload.keys():
            if key in data and isinstance(data[key], list):
                payload[key] = data[key]
        return payload


class CustomCSVAdapter(BaseImportAdapter):
    """
    Supports:
    1. A single stops CSV (columns: id, name, lat, lng, administrative_area, city, stop_type, aliases)
    2. A unified multi-entity CSV with a `record_type` column (`stop`, `route`, `edge`, `fare`)
    3. A JSON-encoded dict mapping entity names to CSV strings: {"stops": "...", "routes": "...", "edges": "..."}
    """

    import_method = "csv"

    def _parse_csv_rows(self, text: str) -> List[Dict[str, str]]:
        if not text or not text.strip():
            return []
        reader = csv.DictReader(io.StringIO(text.strip()))
        return [dict(row) for row in reader]

    def parse(self, file_content: Union[str, bytes, Dict[str, str]]) -> Dict[str, List[Dict[str, Any]]]:
        if isinstance(file_content, bytes):
            file_content = file_content.decode("utf-8")

        payload = _empty_payload()

        # Check if multi-CSV bundle passed as dict or JSON string
        if isinstance(file_content, str) and file_content.lstrip().startswith("{"):
            bundle = json.loads(file_content)
        elif isinstance(file_content, dict):
            bundle = file_content
        else:
            bundle = None

        if bundle is not None:
            for s in self._parse_csv_rows(bundle.get("stops", "")):
                payload["stops"].append(self._normalize_stop_row(s))
            for r in self._parse_csv_rows(bundle.get("routes", "")):
                payload["routes"].append(self._normalize_route_row(r))
            for e in self._parse_csv_rows(bundle.get("edges", "")):
                payload["edges"].append(self._normalize_edge_row(e))
            for f in self._parse_csv_rows(bundle.get("fares", "")):
                payload["fares"].append(f)
            return payload

        rows = self._parse_csv_rows(str(file_content))
        for row in rows:
            rtype = (row.get("record_type") or "").strip().lower()
            if rtype == "route":
                payload["routes"].append(self._normalize_route_row(row))
            elif rtype == "edge":
                payload["edges"].append(self._normalize_edge_row(row))
            elif rtype == "fare":
                payload["fares"].append(row)
            else:
                payload["stops"].append(self._normalize_stop_row(row))

        return payload

    def _normalize_stop_row(self, row: Dict[str, str]) -> Dict[str, Any]:
        aliases_raw = row.get("aliases") or ""
        aliases = [a.strip() for a in aliases_raw.split("|") if a.strip()]
        return {
            "id": (row.get("id") or row.get("stop_id") or "").strip() or None,
            "name": (row.get("name") or row.get("stop_name") or "").strip(),
            "lat": float(row["lat"]) if row.get("lat") not in (None, "") else (float(row["stop_lat"]) if row.get("stop_lat") not in (None, "") else None),
            "lng": float(row["lng"]) if row.get("lng") not in (None, "") else (float(row["stop_lon"]) if row.get("stop_lon") not in (None, "") else None),
            "administrative_area": (row.get("administrative_area") or row.get("lga") or "").strip() or None,
            "city": (row.get("city") or "Lagos").strip(),
            "stop_type": (row.get("stop_type") or "stop").strip().lower(),
            "verification_status": (row.get("verification_status") or "unverified").strip().lower(),
            "confidence_score": float(row["confidence_score"]) if row.get("confidence_score") not in (None, "") else 0.6,
            "aliases": aliases,
        }

    def _normalize_route_row(self, row: Dict[str, str]) -> Dict[str, Any]:
        return {
            "id": (row.get("id") or row.get("route_id") or "").strip() or None,
            "code": (row.get("code") or row.get("route_short_name") or "").strip() or None,
            "name": (row.get("name") or row.get("route_long_name") or "").strip(),
            "transport_type": (row.get("transport_type") or row.get("mode") or "bus").strip().lower(),
            "corridor_name": (row.get("corridor_name") or "").strip() or None,
            "operating_hours_start": (row.get("operating_hours_start") or "05:30").strip(),
            "operating_hours_end": (row.get("operating_hours_end") or "22:00").strip(),
            "frequency_minutes": int(row["frequency_minutes"]) if row.get("frequency_minutes") not in (None, "") else 15,
            "calendar_id": (row.get("calendar_id") or "daily").strip(),
            "verification_status": (row.get("verification_status") or "unverified").strip().lower(),
        }

    def _normalize_edge_row(self, row: Dict[str, str]) -> Dict[str, Any]:
        duration_sec = None
        if row.get("base_duration") not in (None, ""):
            duration_sec = float(row["base_duration"])
        elif row.get("duration_minutes") not in (None, ""):
            duration_sec = float(row["duration_minutes"]) * 60.0
        else:
            duration_sec = 300.0
        return {
            "origin_stop_id": (row.get("origin_stop_id") or row.get("source") or "").strip(),
            "dest_stop_id": (row.get("dest_stop_id") or row.get("target") or "").strip(),
            "route_id": (row.get("route_id") or "").strip() or None,
            "transport_type": (row.get("transport_type") or row.get("mode") or "bus").strip().lower(),
            "distance_meters": float(row.get("distance_meters") or row.get("distance") or 0.0),
            "base_duration": duration_sec,
            "base_cost": float(row["base_cost"]) if row.get("base_cost") not in (None, "") else None,
            "fare_type": (row.get("fare_type") or "model_estimate").strip().lower(),
            "verification_status": (row.get("verification_status") or "unverified").strip().lower(),
        }


class GTFSAdapter(BaseImportAdapter):
    """
    Standard GTFS parser supporting zipped GTFS archives (bytes) or a dict of GTFS text files:
    `stops.txt`, `routes.txt`, `trips.txt`, `stop_times.txt`, `calendar.txt`, `frequencies.txt`, `agency.txt`.
    """

    import_method = "gtfs"

    GTFS_ROUTE_TYPE_MAP = {
        "0": "brt",
        "1": "rail",
        "2": "rail",
        "3": "bus",
        "4": "ferry",
        "700": "bus",
        "702": "brt",
        "715": "danfo",
    }

    @staticmethod
    def _parse_gtfs_time_seconds(val: str) -> int:
        parts = val.strip().split(":")
        if len(parts) != 3:
            return 0
        return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])

    def _read_tables(self, file_content: Union[str, bytes, Dict[str, str]]) -> Dict[str, List[Dict[str, str]]]:
        raw_files: Dict[str, str] = {}
        if isinstance(file_content, bytes):
            with zipfile.ZipFile(io.BytesIO(file_content)) as zf:
                for name in zf.namelist():
                    base = name.split("/")[-1]
                    if base.endswith(".txt"):
                        raw_files[base] = zf.read(name).decode("utf-8-sig")
        elif isinstance(file_content, dict):
            raw_files = file_content
        elif isinstance(file_content, str):
            raw_files = json.loads(file_content)

        tables: Dict[str, List[Dict[str, str]]] = {}
        for fname, content in raw_files.items():
            if not content or not content.strip():
                tables[fname] = []
            else:
                tables[fname] = [dict(r) for r in csv.DictReader(io.StringIO(content.strip()))]
        return tables

    def parse(self, file_content: Union[str, bytes, Dict[str, str]]) -> Dict[str, List[Dict[str, Any]]]:
        tables = self._read_tables(file_content)
        payload = _empty_payload()

        # Agencies -> Operators
        for ag in tables.get("agency.txt", []):
            payload["operators"].append(
                {
                    "code": (ag.get("agency_id") or ag.get("agency_name", "agency")).lower().replace(" ", "_"),
                    "name": ag.get("agency_name", "Transit Agency").strip(),
                    "operator_type": "public_agency",
                    "website": ag.get("agency_url"),
                    "verification_status": "provider_supplied",
                }
            )

        # Calendars
        for cal in tables.get("calendar.txt", []):
            payload["calendars"].append(
                {
                    "code": cal["service_id"].strip(),
                    "name": f"GTFS Service {cal['service_id'].strip()}",
                    "monday": cal.get("monday") == "1",
                    "tuesday": cal.get("tuesday") == "1",
                    "wednesday": cal.get("wednesday") == "1",
                    "thursday": cal.get("thursday") == "1",
                    "friday": cal.get("friday") == "1",
                    "saturday": cal.get("saturday") == "1",
                    "sunday": cal.get("sunday") == "1",
                    "start_date": cal.get("start_date"),
                    "end_date": cal.get("end_date"),
                    "status": "active",
                }
            )

        # Stops
        for st in tables.get("stops.txt", []):
            if not st.get("stop_id") or not st.get("stop_name"):
                continue
            payload["stops"].append(
                {
                    "id": st["stop_id"].strip(),
                    "name": st["stop_name"].strip(),
                    "lat": float(st["stop_lat"]) if st.get("stop_lat") else None,
                    "lng": float(st["stop_lon"]) if st.get("stop_lon") else None,
                    "stop_type": "terminal" if st.get("location_type") == "1" else "stop",
                    "city": "Lagos",
                    "verification_status": "provider_supplied",
                    "confidence_score": 0.9,
                }
            )

        # Routes
        route_modes: Dict[str, str] = {}
        for rt in tables.get("routes.txt", []):
            rid = rt.get("route_id", "").strip()
            if not rid:
                continue
            mode = self.GTFS_ROUTE_TYPE_MAP.get(str(rt.get("route_type", "3")).strip(), "bus")
            if "brt" in (rt.get("route_long_name", "") + rt.get("route_short_name", "")).lower():
                mode = "brt"
            route_modes[rid] = mode
            payload["routes"].append(
                {
                    "id": rid,
                    "code": (rt.get("route_short_name") or rid).strip(),
                    "name": (rt.get("route_long_name") or rt.get("route_short_name") or rid).strip(),
                    "transport_type": mode,
                    "operator_code": (rt.get("agency_id") or "").strip().lower().replace(" ", "_") or None,
                    "verification_status": "provider_supplied",
                    "confidence_score": 0.9,
                }
            )

        # Frequencies by trip_id
        trip_freq: Dict[str, int] = {}
        for fr in tables.get("frequencies.txt", []):
            tid = fr.get("trip_id", "").strip()
            if tid and fr.get("headway_secs"):
                trip_freq[tid] = max(1, int(round(int(fr["headway_secs"]) / 60.0)))

        # Trips -> Route mapping
        trip_to_route: Dict[str, str] = {}
        route_calendar: Dict[str, str] = {}
        for tr in tables.get("trips.txt", []):
            tid = tr.get("trip_id", "").strip()
            rid = tr.get("route_id", "").strip()
            if tid and rid:
                trip_to_route[tid] = rid
                if tr.get("service_id") and rid not in route_calendar:
                    route_calendar[rid] = tr["service_id"].strip()

        # Stop times -> group by trip, pick representative trip per route to emit route_stops + edges
        stop_times_by_trip: Dict[str, List[Dict[str, str]]] = {}
        for stt in tables.get("stop_times.txt", []):
            tid = stt.get("trip_id", "").strip()
            if tid:
                stop_times_by_trip.setdefault(tid, []).append(stt)

        seen_route_patterns = set()
        seen_edges = set()
        for tid, st_rows in stop_times_by_trip.items():
            rid = trip_to_route.get(tid)
            if not rid or rid in seen_route_patterns:
                continue
            st_rows.sort(key=lambda r: int(r.get("stop_sequence", 0)))
            seen_route_patterns.add(rid)

            for seq_idx, row in enumerate(st_rows, start=1):
                payload["route_stops"].append(
                    {
                        "route_id": rid,
                        "bus_stop_id": row["stop_id"].strip(),
                        "stop_sequence": seq_idx,
                    }
                )

            for i in range(len(st_rows) - 1):
                u = st_rows[i]
                v = st_rows[i + 1]
                edge_key = (u["stop_id"].strip(), v["stop_id"].strip(), rid)
                if edge_key in seen_edges:
                    continue
                seen_edges.add(edge_key)

                t1 = self._parse_gtfs_time_seconds(u.get("departure_time") or u.get("arrival_time") or "00:00:00")
                t2 = self._parse_gtfs_time_seconds(v.get("arrival_time") or v.get("departure_time") or "00:00:00")
                dur_sec = max(60, t2 - t1) if t2 > t1 else 300

                payload["edges"].append(
                    {
                        "origin_stop_id": u["stop_id"].strip(),
                        "dest_stop_id": v["stop_id"].strip(),
                        "route_id": rid,
                        "transport_type": route_modes.get(rid, "bus"),
                        "distance_meters": 0.0,
                        "base_duration": float(dur_sec),
                        "base_cost": None,
                        "fare_type": "model_estimate",
                        "verification_status": "provider_supplied",
                        "confidence_score": 0.9,
                    }
                )

            # Attach headway/calendar back to route dict
            for rt in payload["routes"]:
                if rt["id"] == rid:
                    if tid in trip_freq:
                        rt["frequency_minutes"] = trip_freq[tid]
                    if rid in route_calendar:
                        rt["calendar_id"] = route_calendar[rid]

        return payload


class CuratedRecordsAdapter(BaseImportAdapter):
    """
    Parses Rydr curated corridor definitions (where each corridor specifies an ordered stop sequence
    and segment attributes) into canonical stops, routes, route_stops, directed edges, and fare records.
    """

    import_method = "curated"

    def parse(self, file_content: Union[str, bytes, Dict[str, str]]) -> Dict[str, List[Dict[str, Any]]]:
        if isinstance(file_content, bytes):
            file_content = file_content.decode("utf-8")
        data = json.loads(file_content) if isinstance(file_content, str) else file_content

        payload = _empty_payload()
        payload["operators"] = data.get("operators", [])
        payload["modes"] = data.get("modes", [])
        payload["calendars"] = data.get("calendars", [])
        payload["stops"] = data.get("stops", [])

        for corridor in data.get("corridors", []):
            rid = corridor["id"]
            mode = corridor["transport_type"].lower()
            stop_ids = corridor.get("stop_ids", [])
            bidirectional = corridor.get("bidirectional", True)

            payload["routes"].append(
                {
                    "id": rid,
                    "code": corridor.get("code", rid),
                    "name": corridor["name"],
                    "transport_type": mode,
                    "operator_code": corridor.get("operator_code"),
                    "corridor_name": corridor.get("corridor_name"),
                    "city": corridor.get("city", "Lagos"),
                    "operating_hours_start": corridor.get("operating_hours_start", "05:30"),
                    "operating_hours_end": corridor.get("operating_hours_end", "22:00"),
                    "frequency_minutes": corridor.get("frequency_minutes", 12),
                    "calendar_id": corridor.get("calendar_id", "daily"),
                    "verification_status": corridor.get("verification_status", "estimated"),
                    "confidence_score": corridor.get("confidence_score", 0.75),
                }
            )

            for seq, sid in enumerate(stop_ids, start=1):
                payload["route_stops"].append(
                    {
                        "route_id": rid,
                        "bus_stop_id": sid,
                        "stop_sequence": seq,
                    }
                )

            segments = corridor.get("segments")
            if segments:
                for seg in segments:
                    edge = {
                        "origin_stop_id": seg["origin_stop_id"],
                        "dest_stop_id": seg["dest_stop_id"],
                        "route_id": rid,
                        "transport_type": mode,
                        "distance_meters": float(seg.get("distance_meters", 0.0)),
                        "base_duration": float(seg.get("duration_minutes", 10) * 60.0),
                        "base_cost": float(seg["fare_ngn"]) if seg.get("fare_ngn") is not None else None,
                        "fare_type": seg.get("fare_type", corridor.get("fare_type", "model_estimate")),
                        "verification_status": seg.get("verification_status", corridor.get("verification_status", "estimated")),
                        "confidence_score": float(seg.get("confidence_score", corridor.get("confidence_score", 0.75))),
                    }
                    payload["edges"].append(edge)
                    if bidirectional:
                        rev = dict(edge)
                        rev["origin_stop_id"] = seg["dest_stop_id"]
                        rev["dest_stop_id"] = seg["origin_stop_id"]
                        payload["edges"].append(rev)

            if corridor.get("typical_full_fare_ngn") is not None and len(stop_ids) >= 2:
                payload["fares"].append(
                    {
                        "route_id": rid,
                        "origin_stop_id": stop_ids[0],
                        "dest_stop_id": stop_ids[-1],
                        "transport_type": mode,
                        "amount_ngn": float(corridor["typical_full_fare_ngn"]),
                        "fare_type": corridor.get("fare_type", "model_estimate"),
                    }
                )

        # Also pass through any explicit walking transfer links
        for link in data.get("transfer_links", []):
            payload["edges"].append(
                {
                    "origin_stop_id": link["origin_stop_id"],
                    "dest_stop_id": link["dest_stop_id"],
                    "route_id": None,
                    "transport_type": "walk",
                    "distance_meters": float(link.get("distance_meters", 250.0)),
                    "base_duration": float(link.get("duration_minutes", 4) * 60.0),
                    "base_cost": 0.0,
                    "fare_type": "verified",
                    "verification_status": "estimated",
                    "confidence_score": 0.95,
                }
            )
            if link.get("bidirectional", True):
                payload["edges"].append(
                    {
                        "origin_stop_id": link["dest_stop_id"],
                        "dest_stop_id": link["origin_stop_id"],
                        "route_id": None,
                        "transport_type": "walk",
                        "distance_meters": float(link.get("distance_meters", 250.0)),
                        "base_duration": float(link.get("duration_minutes", 4) * 60.0),
                        "base_cost": 0.0,
                        "fare_type": "verified",
                        "verification_status": "estimated",
                        "confidence_score": 0.95,
                    }
                )

        return payload

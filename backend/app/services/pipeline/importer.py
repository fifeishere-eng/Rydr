import datetime
import logging
import uuid
from typing import Dict, Any, List, Optional, Union
from sqlalchemy.orm import Session
from app.models.base import make_wkt_point
from app.models.transit import (
    BusStop,
    BusStopAlias,
    DataSource,
    Edge,
    FareRecord,
    FrequencyRecord,
    IngestionJob,
    Route,
    RouteStop,
    ServiceCalendar,
    TransportMode,
    TransportOperator,
    VerificationRecord,
)
from app.services.pipeline.adapters import BaseImportAdapter, EXTERNAL_PROVIDER_CATALOG
from app.services.location_service import extract_coords, haversine_meters

logger = logging.getLogger(__name__)

VERIFICATION_TRUST_RANK = {
    "disputed": 0,
    "unverified": 1,
    "community_submitted": 2,
    "estimated": 3,
    "provider_supplied": 4,
    "verified": 5,
}


class TransitImporter:
    def __init__(self, db: Session, adapter: BaseImportAdapter):
        self.db = db
        self.adapter = adapter

    def _ensure_data_source(self, source_name: str) -> DataSource:
        code = source_name.lower().replace(" ", "_")
        ds = self.db.query(DataSource).filter(DataSource.code == code).first()
        if ds:
            return ds

        catalog_match = next((c for c in EXTERNAL_PROVIDER_CATALOG if c["code"] == code), None)
        ds = DataSource(
            code=code,
            name=catalog_match["name"] if catalog_match else source_name,
            source_type=catalog_match["source_type"] if catalog_match else self.adapter.import_method,
            license=catalog_match["license"] if catalog_match else "Unspecified",
            attribution=catalog_match["attribution"] if catalog_match else source_name,
            access_method=catalog_match["access_method"] if catalog_match else self.adapter.import_method,
            url=catalog_match["url"] if catalog_match else None,
            coverage_area=catalog_match["coverage_area"] if catalog_match else "Lagos State",
            refresh_policy=catalog_match["refresh_policy"] if catalog_match else "manual",
            status="active",
        )
        self.db.add(ds)
        self.db.flush()
        return ds

    @staticmethod
    def _is_valid_lat_lng(lat: Any, lng: Any) -> bool:
        try:
            f_lat = float(lat)
            f_lng = float(lng)
            return -90.0 <= f_lat <= 90.0 and -180.0 <= f_lng <= 180.0 and not (f_lat == 0.0 and f_lng == 0.0)
        except (TypeError, ValueError):
            return False

    def import_data_with_report(
        self,
        file_content: Union[str, bytes, Dict[str, str]],
        source_name: str,
        replace_unverified: bool = False,
    ) -> Dict[str, Any]:
        """
        Full ingestion workflow:
        1. Parse via adapter
        2. Validate structure & coordinates
        3. Normalize fields
        4. Deduplicate stops/routes/edges
        5. Detect conflicts and protect verified records from lower-trust overwrites
        6. Store provenance, verification records, and IngestionJob quality report
        """
        now = datetime.datetime.now(datetime.timezone.utc)
        ds = self._ensure_data_source(source_name)
        job = IngestionJob(
            data_source_id=ds.id,
            source_name=source_name,
            import_method=self.adapter.import_method,
            status="running",
            started_at=now,
        )
        self.db.add(job)
        self.db.flush()

        warnings: List[str] = []
        conflicts: List[Dict[str, Any]] = []
        received = 0
        imported = 0
        skipped = 0

        try:
            parsed = self.adapter.parse(file_content)
            stops_in = parsed.get("stops", [])
            routes_in = parsed.get("routes", [])
            edges_in = parsed.get("edges", [])
            route_stops_in = parsed.get("route_stops", [])
            fares_in = parsed.get("fares", [])
            freqs_in = parsed.get("frequencies", [])

            received = len(stops_in) + len(routes_in) + len(edges_in) + len(fares_in)
            if not stops_in and not routes_in and not edges_in:
                job.status = "failed"
                job.error_summary = "No stops, routes, or edges found in import payload."
                job.completed_at = datetime.datetime.now(datetime.timezone.utc)
                self.db.commit()
                return {
                    "success": False,
                    "job_id": job.id,
                    "status": job.status,
                    "error": job.error_summary,
                }

            # 1. Upsert TransportModes
            mode_map: Dict[str, TransportMode] = {m.code: m for m in self.db.query(TransportMode).all()}
            for m in parsed.get("modes", []):
                code = m["code"].lower().strip()
                if code not in mode_map:
                    tm = TransportMode(
                        code=code,
                        name=m["name"],
                        default_speed_kmh=float(m.get("default_speed_kmh", 15.0)),
                        base_fare_ngn=float(m.get("base_fare_ngn", 0.0)),
                        per_km_fare_ngn=float(m.get("per_km_fare_ngn", 20.0)),
                    )
                    self.db.add(tm)
                    self.db.flush()
                    mode_map[code] = tm

            # 2. Upsert TransportOperators
            op_map: Dict[str, TransportOperator] = {o.code: o for o in self.db.query(TransportOperator).all()}
            for o in parsed.get("operators", []):
                code = o["code"].lower().strip()
                if code not in op_map:
                    op_rec = TransportOperator(
                        code=code,
                        name=o["name"],
                        operator_type=o.get("operator_type", "union"),
                        city=o.get("city", "Lagos"),
                        website=o.get("website"),
                        verification_status=o.get("verification_status", "verified"),
                    )
                    self.db.add(op_rec)
                    self.db.flush()
                    op_map[code] = op_rec

            # 3. Upsert ServiceCalendars
            cal_map: Dict[str, ServiceCalendar] = {c.code: c for c in self.db.query(ServiceCalendar).all()}
            for cal in parsed.get("calendars", []):
                code = cal["code"].strip()
                if code not in cal_map:
                    c_rec = ServiceCalendar(
                        code=code,
                        name=cal.get("name", code),
                        description=cal.get("description"),
                        city=cal.get("city", "Lagos"),
                        monday=bool(cal.get("monday", True)),
                        tuesday=bool(cal.get("tuesday", True)),
                        wednesday=bool(cal.get("wednesday", True)),
                        thursday=bool(cal.get("thursday", True)),
                        friday=bool(cal.get("friday", True)),
                        saturday=bool(cal.get("saturday", True)),
                        sunday=bool(cal.get("sunday", True)),
                        start_date=cal.get("start_date"),
                        end_date=cal.get("end_date"),
                        exception_dates=cal.get("exception_dates"),
                        status=cal.get("status", "active"),
                    )
                    self.db.add(c_rec)
                    self.db.flush()
                    cal_map[code] = c_rec

            # 4. Ingest BusStops with validation, deduplication & verified-record protection
            existing_stops = self.db.query(BusStop).all()
            stops_by_id: Dict[str, BusStop] = {s.id: s for s in existing_stops}
            stop_id_remap: Dict[str, str] = {}

            for s in stops_in:
                name = (s.get("name") or "").strip()
                lat = s.get("lat")
                lng = s.get("lng")
                if not name or not self._is_valid_lat_lng(lat, lng):
                    skipped += 1
                    warnings.append(f"Skipped invalid stop: {s.get('id') or name or 'unnamed'}")
                    continue

                f_lat, f_lng = float(lat), float(lng)
                incoming_id = (s.get("id") or f"stop-{uuid.uuid4().hex[:8]}").strip()
                incoming_ver = (s.get("verification_status") or "unverified").lower()
                incoming_trust = VERIFICATION_TRUST_RANK.get(incoming_ver, 1)

                existing = stops_by_id.get(incoming_id)

                # Spatial + normalized-name deduplication against existing stops
                if existing is None:
                    norm_name = name.lower()
                    for cand in stops_by_id.values():
                        c_lat, c_lng = extract_coords(cand)
                        if c_lat is not None and c_lng is not None:
                            if cand.name.lower() == norm_name and haversine_meters(f_lat, f_lng, c_lat, c_lng) <= 50.0:
                                existing = cand
                                stop_id_remap[incoming_id] = cand.id
                                break

                if existing is not None:
                    existing_trust = VERIFICATION_TRUST_RANK.get(existing.verification_status, 1)
                    if existing.verification_status == "verified" and incoming_trust < existing_trust:
                        conflicts.append(
                            {
                                "entity_type": "bus_stop",
                                "entity_id": existing.id,
                                "reason": "Protected verified stop from lower-trust overwrite",
                                "incoming_name": name,
                                "incoming_status": incoming_ver,
                            }
                        )
                        skipped += 1
                        continue
                    # Update allowed when incoming trust >= existing trust or explicit replace_unverified
                    if incoming_trust >= existing_trust or replace_unverified:
                        existing.name = name
                        existing.latitude = f_lat
                        existing.longitude = f_lng
                        existing.geom = make_wkt_point(f_lng, f_lat)
                        existing.administrative_area = s.get("administrative_area") or existing.administrative_area
                        existing.city = s.get("city") or existing.city
                        existing.stop_type = s.get("stop_type") or existing.stop_type
                        existing.verification_status = incoming_ver
                        existing.confidence_score = float(s.get("confidence_score", existing.confidence_score))
                        existing.source_id = ds.id
                        existing.import_method = self.adapter.import_method
                        imported += 1
                    else:
                        skipped += 1
                else:
                    new_stop = BusStop(
                        id=incoming_id,
                        name=name,
                        administrative_area=s.get("administrative_area"),
                        city=s.get("city", "Lagos"),
                        state=s.get("state", "Lagos"),
                        stop_type=s.get("stop_type", "stop"),
                        latitude=f_lat,
                        longitude=f_lng,
                        geom=make_wkt_point(f_lng, f_lat),
                        status="active",
                        source_id=ds.id,
                        import_method=self.adapter.import_method,
                        imported_at=now,
                        last_verified_at=now if incoming_ver == "verified" else None,
                        verification_status=incoming_ver,
                        confidence_score=float(s.get("confidence_score", 0.7)),
                    )
                    self.db.add(new_stop)
                    self.db.flush()
                    stops_by_id[new_stop.id] = new_stop
                    imported += 1

                    # Record provenance audit
                    self.db.add(
                        VerificationRecord(
                            entity_type="bus_stop",
                            entity_id=new_stop.id,
                            verification_status=incoming_ver,
                            confidence_score=new_stop.confidence_score,
                            verified_by=source_name,
                            source_id=ds.id,
                            notes=f"Imported via {self.adapter.import_method}",
                        )
                    )

                # Upsert aliases
                target_stop_id = stop_id_remap.get(incoming_id, incoming_id)
                for alias_text in s.get("aliases", []):
                    alias_clean = alias_text.strip()
                    if not alias_clean:
                        continue
                    exists_alias = (
                        self.db.query(BusStopAlias)
                        .filter(BusStopAlias.bus_stop_id == target_stop_id, BusStopAlias.alias == alias_clean)
                        .first()
                    )
                    if not exists_alias:
                        self.db.add(BusStopAlias(bus_stop_id=target_stop_id, alias=alias_clean, weight=1.0))

            # 5. Ingest Routes
            routes_by_id: Dict[str, Route] = {r.id: r for r in self.db.query(Route).all()}
            for r in routes_in:
                name = (r.get("name") or "").strip()
                if not name:
                    skipped += 1
                    continue
                rid = (r.get("id") or f"rt-{uuid.uuid4().hex[:8]}").strip()
                incoming_ver = (r.get("verification_status") or "unverified").lower()
                incoming_trust = VERIFICATION_TRUST_RANK.get(incoming_ver, 1)
                mode_code = (r.get("transport_type") or r.get("mode") or "bus").lower().strip()
                op_code = (r.get("operator_code") or "").lower().strip()
                cal_code = (r.get("calendar_id") or "daily").strip()

                existing_rt = routes_by_id.get(rid)
                if existing_rt is not None:
                    existing_trust = VERIFICATION_TRUST_RANK.get(existing_rt.verification_status, 1)
                    if existing_rt.verification_status == "verified" and incoming_trust < existing_trust:
                        conflicts.append(
                            {
                                "entity_type": "route",
                                "entity_id": existing_rt.id,
                                "reason": "Protected verified route from lower-trust overwrite",
                            }
                        )
                        skipped += 1
                        continue
                    existing_rt.name = name
                    existing_rt.transport_type = mode_code
                    existing_rt.operating_hours_start = r.get("operating_hours_start") or existing_rt.operating_hours_start
                    existing_rt.operating_hours_end = r.get("operating_hours_end") or existing_rt.operating_hours_end
                    existing_rt.frequency_minutes = r.get("frequency_minutes") or existing_rt.frequency_minutes
                    existing_rt.calendar_id = cal_code
                    existing_rt.verification_status = incoming_ver
                    existing_rt.confidence_score = float(r.get("confidence_score", existing_rt.confidence_score))
                    existing_rt.source_id = ds.id
                    imported += 1
                else:
                    new_rt = Route(
                        id=rid,
                        code=r.get("code") or rid,
                        name=name,
                        transport_type=mode_code,
                        operator_id=op_map[op_code].id if op_code in op_map else None,
                        transport_mode_id=mode_map[mode_code].id if mode_code in mode_map else None,
                        service_calendar_id=cal_map[cal_code].id if cal_code in cal_map else None,
                        city=r.get("city", "Lagos"),
                        corridor_name=r.get("corridor_name"),
                        direction=r.get("direction"),
                        status="active",
                        operating_hours_start=r.get("operating_hours_start", "05:30"),
                        operating_hours_end=r.get("operating_hours_end", "22:00"),
                        frequency_minutes=r.get("frequency_minutes", 15),
                        calendar_id=cal_code,
                        source_id=ds.id,
                        import_method=self.adapter.import_method,
                        imported_at=now,
                        last_verified_at=now if incoming_ver == "verified" else None,
                        verification_status=incoming_ver,
                        confidence_score=float(r.get("confidence_score", 0.7)),
                    )
                    self.db.add(new_rt)
                    self.db.flush()
                    routes_by_id[new_rt.id] = new_rt
                    imported += 1

            # 6. Ingest RouteStops
            for rs in route_stops_in:
                rid = rs.get("route_id")
                sid = stop_id_remap.get(rs.get("bus_stop_id", ""), rs.get("bus_stop_id", ""))
                if rid not in routes_by_id or sid not in stops_by_id:
                    continue
                exists_rs = (
                    self.db.query(RouteStop)
                    .filter(
                        RouteStop.route_id == rid,
                        RouteStop.bus_stop_id == sid,
                        RouteStop.stop_sequence == int(rs["stop_sequence"]),
                    )
                    .first()
                )
                if not exists_rs:
                    self.db.add(
                        RouteStop(
                            route_id=rid,
                            bus_stop_id=sid,
                            stop_sequence=int(rs["stop_sequence"]),
                        )
                    )

            # 7. Ingest Canonical Edges
            for e in edges_in:
                raw_origin = e.get("origin_stop_id") or e.get("source")
                raw_dest = e.get("dest_stop_id") or e.get("target")
                origin_id = stop_id_remap.get(raw_origin, raw_origin) if raw_origin else None
                dest_id = stop_id_remap.get(raw_dest, raw_dest) if raw_dest else None

                if not origin_id or not dest_id or origin_id not in stops_by_id or dest_id not in stops_by_id:
                    skipped += 1
                    warnings.append(f"Skipped edge with missing stop ref: {raw_origin} -> {raw_dest}")
                    continue
                if origin_id == dest_id:
                    skipped += 1
                    continue

                rid = e.get("route_id")
                if rid and rid not in routes_by_id:
                    rid = None

                mode = (e.get("transport_type") or e.get("mode") or (routes_by_id[rid].transport_type if rid else "bus")).lower()
                dist_m = float(e.get("distance_meters") or e.get("distance") or 0.0)
                if dist_m <= 0.0:
                    o_lat, o_lng = extract_coords(stops_by_id[origin_id])
                    d_lat, d_lng = extract_coords(stops_by_id[dest_id])
                    if o_lat is not None and d_lat is not None:
                        dist_m = round(haversine_meters(o_lat, o_lng, d_lat, d_lng), 1)

                base_dur = e.get("base_duration")
                if base_dur is None:
                    base_dur = float(e.get("duration_minutes", 5)) * 60.0
                base_dur = max(60.0, float(base_dur))

                base_cost = float(e["base_cost"]) if e.get("base_cost") is not None else None
                incoming_ver = (e.get("verification_status") or "estimated").lower()
                incoming_trust = VERIFICATION_TRUST_RANK.get(incoming_ver, 1)

                existing_edge = (
                    self.db.query(Edge)
                    .filter(
                        Edge.origin_stop_id == origin_id,
                        Edge.dest_stop_id == dest_id,
                        Edge.route_id == rid,
                        Edge.transport_type == mode,
                    )
                    .first()
                )
                if existing_edge is not None:
                    existing_trust = VERIFICATION_TRUST_RANK.get(existing_edge.verification_status, 1)
                    if existing_edge.verification_status == "verified" and incoming_trust < existing_trust:
                        conflicts.append(
                            {
                                "entity_type": "edge",
                                "entity_id": existing_edge.id,
                                "reason": "Protected verified edge from lower-trust overwrite",
                            }
                        )
                        skipped += 1
                        continue
                    existing_edge.distance_meters = dist_m
                    existing_edge.base_duration = base_dur
                    existing_edge.base_cost = base_cost
                    existing_edge.fare_type = e.get("fare_type", existing_edge.fare_type)
                    existing_edge.confidence_score = float(e.get("confidence_score", existing_edge.confidence_score))
                    existing_edge.verification_status = incoming_ver
                    existing_edge.source_id = ds.id
                    imported += 1
                else:
                    self.db.add(
                        Edge(
                            origin_stop_id=origin_id,
                            dest_stop_id=dest_id,
                            route_id=rid,
                            transport_type=mode,
                            distance_meters=dist_m,
                            base_duration=base_dur,
                            base_cost=base_cost,
                            fare_type=e.get("fare_type", "model_estimate"),
                            confidence_score=float(e.get("confidence_score", 0.75)),
                            status="active",
                            source_id=ds.id,
                            verification_status=incoming_ver,
                            last_verified_at=now if incoming_ver == "verified" else None,
                        )
                    )
                    imported += 1

            # 8. Ingest Fares
            for f in fares_in:
                if f.get("amount_ngn") is None:
                    continue
                self.db.add(
                    FareRecord(
                        route_id=f.get("route_id") if f.get("route_id") in routes_by_id else None,
                        origin_stop_id=stop_id_remap.get(f.get("origin_stop_id", ""), f.get("origin_stop_id")) if f.get("origin_stop_id") else None,
                        dest_stop_id=stop_id_remap.get(f.get("dest_stop_id", ""), f.get("dest_stop_id")) if f.get("dest_stop_id") else None,
                        transport_type=(f.get("transport_type") or "bus").lower(),
                        amount_ngn=float(f["amount_ngn"]),
                        min_amount_ngn=float(f["min_amount_ngn"]) if f.get("min_amount_ngn") is not None else None,
                        max_amount_ngn=float(f["max_amount_ngn"]) if f.get("max_amount_ngn") is not None else None,
                        fare_type=f.get("fare_type", "model_estimate"),
                        source_id=ds.id,
                    )
                )
                imported += 1

            # 9. Ingest Frequencies
            for fr in freqs_in:
                if fr.get("route_id") in routes_by_id:
                    self.db.add(
                        FrequencyRecord(
                            route_id=fr["route_id"],
                            start_time=fr.get("start_time", "06:00"),
                            end_time=fr.get("end_time", "22:00"),
                            headway_minutes=int(fr.get("headway_minutes", 15)),
                            is_peak=bool(fr.get("is_peak", False)),
                            verification_status=fr.get("verification_status", "estimated"),
                        )
                    )

            # Finalize job metrics & quality score
            quality_score = round((imported / max(1, received)) * 100.0, 1)
            job.records_received = received
            job.records_imported = imported
            job.records_skipped = skipped
            job.conflicts_detected = len(conflicts)
            job.quality_score = min(100.0, quality_score)
            job.status = "completed_with_warnings" if (warnings or conflicts) else "completed"
            job.report_payload = {
                "warnings": warnings[:50],
                "conflicts": conflicts[:50],
            }
            job.completed_at = datetime.datetime.now(datetime.timezone.utc)
            ds.last_synced_at = job.completed_at

            self.db.commit()
            logger.info(
                "Ingestion job %s finished (%s): %d imported, %d skipped, %d conflicts",
                job.id,
                job.status,
                imported,
                skipped,
                len(conflicts),
            )
            return {
                "success": True,
                "job_id": job.id,
                "status": job.status,
                "records_received": received,
                "records_imported": imported,
                "records_skipped": skipped,
                "conflicts_detected": len(conflicts),
                "quality_score": job.quality_score,
                "warnings": warnings[:20],
                "conflicts": conflicts[:20],
            }

        except Exception as exc:
            self.db.rollback()
            logger.error("Import failed: %s", str(exc))
            return {
                "success": False,
                "job_id": job.id,
                "status": "failed",
                "error": str(exc),
            }

    def import_data(self, file_content: Union[str, bytes, Dict[str, str]], source_name: str) -> bool:
        report = self.import_data_with_report(file_content, source_name)
        return bool(report.get("success"))

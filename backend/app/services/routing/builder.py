import datetime
import uuid
import networkx as nx
from typing import List, Dict, Any, Tuple, Optional
from app.schemas.journey import JourneyObject, JourneyLeg, LegStop, Metric, Badge, TimelineItem
from app.services.routing.estimators import ETAEstimator, FareEstimator
from app.services.routing.geometry import (
    GEOMETRY_SOURCE_CORRIDOR_DIRECT,
    GEOMETRY_SOURCE_OSM_ROAD_APPROX,
    OSM_ATTRIBUTION_TEXT,
    encode_polyline,
    extract_edge_coordinates,
    resolve_leg_geometry_source,
    stitch_coordinate_sequences,
)


MODE_DISPLAY_LABELS = {
    "walk": "Walk",
    "brt": "BRT",
    "danfo": "Danfo",
    "keke": "Keke Napep",
    "bus": "Bus",
    "ferry": "Ferry",
}


class JourneyBuilder:
    def __init__(self, graph: nx.DiGraph, snapshot_version: str = "v1"):
        self.graph = graph
        self.snapshot_version = snapshot_version

    @staticmethod
    def _build_leg_instruction(leg: JourneyLeg, is_transfer: bool = False) -> str:
        mode_label = MODE_DISPLAY_LABELS.get(leg.mode.lower(), leg.mode.upper())
        if leg.mode.lower() == "walk":
            if leg.geometry_source == GEOMETRY_SOURCE_CORRIDOR_DIRECT:
                return f"Walk ~{leg.duration_minutes} min (~{leg.distance_meters}m est.) from {leg.start_name} to {leg.end_name}."
            return f"Walk {leg.duration_minutes} min ({leg.distance_meters}m) from {leg.start_name} to {leg.end_name}."
        prefix = "Transfer and board" if is_transfer else "Board"
        route_part = f" ({leg.route_name})" if leg.route_name else ""
        fare_part = f" · Est. ₦{int(round(leg.fare_estimate))}" if leg.fare_estimate > 0 else ""
        return (
            f"{prefix} {mode_label}{route_part} at {leg.start_name}, "
            f"ride {leg.duration_minutes} min, and alight at {leg.end_name}{fare_part}."
        )

    def build_journeys(
        self,
        scored_paths: List[Tuple[List[str], float, Dict[str, Any]]],
        departure_time: Optional[datetime.datetime] = None,
    ) -> List[JourneyObject]:
        now = datetime.datetime.now(datetime.timezone.utc)
        base_departure = departure_time or now
        if base_departure.tzinfo is None:
            base_departure = base_departure.replace(tzinfo=datetime.timezone.utc)
        expires = now + datetime.timedelta(minutes=15)

        journeys: List[JourneyObject] = []

        for path, score, metadata in scored_paths:
            legs: List[JourneyLeg] = []
            leg_edge_sources: List[List[str]] = []
            current_leg: Optional[JourneyLeg] = None
            current_leg_sources: List[str] = []
            cursor_time = base_departure

            for i in range(len(path) - 1):
                u = path[i]
                v = path[i + 1]
                u_data = self.graph.nodes[u]
                v_data = self.graph.nodes[v]
                edge_data = self.graph.get_edge_data(u, v)
                if not edge_data:
                    continue

                mode = (edge_data.get("mode") or "bus").lower()
                dist = int(round(float(edge_data.get("distance_meters", 0))))
                dur = max(1, int(round(float(edge_data.get("duration_minutes", ETAEstimator.estimate_minutes(mode, dist))))))
                route_id = edge_data.get("route_id") or None
                route_name = edge_data.get("route_name") or None
                operator = edge_data.get("operator") or None
                ver_status = edge_data.get("verification_status") or "estimated"

                raw_fare = edge_data.get("fare_estimate")
                if raw_fare is None or (isinstance(raw_fare, (int, float)) and raw_fare < 0):
                    fare = FareEstimator.estimate_fare(mode, dist)
                    fare_type = "verified" if mode == "walk" else "model_estimate"
                else:
                    fare = float(raw_fare)
                    fare_type = edge_data.get("fare_type") or ("verified" if mode == "walk" else "model_estimate")

                u_lat, u_lng = float(u_data.get("lat", 0.0)), float(u_data.get("lng", 0.0))
                v_lat, v_lng = float(v_data.get("lat", 0.0)), float(v_data.get("lng", 0.0))
                edge_coords, edge_geom_source = extract_edge_coordinates(
                    edge_data, u_lat, u_lng, v_lat, v_lng
                )

                if current_leg and current_leg.mode == mode and current_leg.route_id == route_id:
                    current_leg.end_name = v_data.get("name", v)
                    current_leg.end_lat = v_lat
                    current_leg.end_lng = v_lng
                    current_leg.duration_minutes += dur
                    current_leg.distance_meters += dist
                    current_leg.fare_estimate = round(current_leg.fare_estimate + fare, 2)
                    cursor_time = cursor_time + datetime.timedelta(minutes=dur)
                    current_leg.arrival_time = cursor_time.isoformat()
                    current_leg.coordinates = stitch_coordinate_sequences(
                        [current_leg.coordinates, edge_coords]
                    )
                    if not current_leg.stops or current_leg.stops[-1].id != v:
                        current_leg.stops.append(
                            LegStop(id=v, name=v_data.get("name", v), lat=v_lat, lng=v_lng)
                        )
                    current_leg_sources.append(edge_geom_source)
                else:
                    if current_leg:
                        legs.append(current_leg)
                        leg_edge_sources.append(current_leg_sources)

                    wait_min = 5 if (legs and mode != "walk") else 0
                    leg_dep = cursor_time + datetime.timedelta(minutes=wait_min)
                    leg_arr = leg_dep + datetime.timedelta(minutes=dur)
                    cursor_time = leg_arr
                    current_leg_sources = [edge_geom_source]

                    current_leg = JourneyLeg(
                        mode=mode,
                        start_name=u_data.get("name", u),
                        end_name=v_data.get("name", v),
                        start_lat=u_lat,
                        start_lng=u_lng,
                        end_lat=v_lat,
                        end_lng=v_lng,
                        departure_time=leg_dep.isoformat(),
                        arrival_time=leg_arr.isoformat(),
                        duration_minutes=dur,
                        distance_meters=dist,
                        coordinates=stitch_coordinate_sequences([edge_coords]),
                        stops=[
                            LegStop(id=u, name=u_data.get("name", u), lat=u_lat, lng=u_lng),
                            LegStop(id=v, name=v_data.get("name", v), lat=v_lat, lng=v_lng),
                        ],
                        geometry_source=edge_geom_source,
                        route_id=route_id,
                        route_name=route_name,
                        operator=operator,
                        wait_time_minutes=wait_min,
                        fare_estimate=round(fare, 2),
                        fare_type=fare_type,
                        duration_type="model_estimate",
                        verification_status=ver_status,
                    )

            if current_leg:
                legs.append(current_leg)
                leg_edge_sources.append(current_leg_sources)

            if not legs:
                continue

            # Drop redundant 0m/<25m boundary walk legs when the journey already has transit legs
            # (e.g. destination coordinate landed directly on the alighting bus stop).
            if len(legs) >= 2 and legs[0].mode == "walk" and legs[0].distance_meters < 25:
                legs.pop(0)
                leg_edge_sources.pop(0)
            if len(legs) >= 2 and legs[-1].mode == "walk" and legs[-1].distance_meters < 25:
                legs.pop(-1)
                leg_edge_sources.pop(-1)

            # Finalize leg geometry provenance, encoded polylines, and clear instructions
            seen_transit = False
            for leg, sources in zip(legs, leg_edge_sources):
                leg.geometry_source = resolve_leg_geometry_source(sources)
                if leg.geometry_source != GEOMETRY_SOURCE_CORRIDOR_DIRECT and len(leg.coordinates) >= 2:
                    leg.polyline = encode_polyline(leg.coordinates)
                else:
                    leg.polyline = None

                is_transfer = seen_transit and leg.mode != "walk"
                leg.instruction = self._build_leg_instruction(leg, is_transfer=is_transfer)
                if leg.mode != "walk":
                    seen_transit = True

            modes_chain = [MODE_DISPLAY_LABELS.get(leg.mode, leg.mode.upper()) for leg in legs]
            unique_modes = []
            for m in [leg.mode for leg in legs]:
                if m not in unique_modes:
                    unique_modes.append(m)

            summary = " → ".join(modes_chain)
            origin_name = legs[0].start_name
            dest_name = legs[-1].end_name

            total_duration = sum(l.duration_minutes + l.wait_time_minutes for l in legs)
            total_fare = round(sum(l.fare_estimate for l in legs), 2)
            total_walk = sum(l.distance_meters for l in legs if l.mode == "walk")

            fare_prefix = "₦" if metadata.get("fare_type") == "verified" else "~₦"
            metrics = [
                Metric(type="duration", value=f"{total_duration} min", label="Est. Time"),
                Metric(type="fare", value=f"{fare_prefix}{int(round(total_fare))}", label="Est. Fare"),
                Metric(type="walk", value=f"{total_walk}m", label="Walk"),
            ]
            timeline = [TimelineItem(mode=leg.mode, duration_minutes=leg.duration_minutes) for leg in legs]

            transfer_text = "Direct journey with no transfers." if metadata["transfers"] == 0 else f"{metadata['transfers']} transfer(s) along major Lagos hubs."
            fare_disclaimer = (
                "Verified fare."
                if metadata.get("fare_type") == "verified"
                else "Fares and travel times are modelled estimates."
            )
            explanation = f"{transfer_text} {fare_disclaimer}"

            geometry_sources = sorted({leg.geometry_source for leg in legs})
            uses_osm_geometry = any(
                leg.geometry_source in (GEOMETRY_SOURCE_OSM_ROAD_APPROX, "mixed")
                for leg in legs
            )
            provenance_payload: Dict[str, Any] = {
                "graph_snapshot_version": self.snapshot_version,
                "fare_type": metadata.get("fare_type", "model_estimate"),
                "duration_type": "model_estimate",
                "geometry_sources": geometry_sources,
            }
            if uses_osm_geometry:
                provenance_payload["map_attribution"] = OSM_ATTRIBUTION_TEXT

            journeys.append(
                JourneyObject(
                    id=str(uuid.uuid4()),
                    summary=summary,
                    origin_name=origin_name,
                    destination_name=dest_name,
                    transport_modes=unique_modes,
                    departure_time=legs[0].departure_time,
                    arrival_time=legs[-1].arrival_time,
                    total_duration_minutes=total_duration,
                    total_walking_meters=total_walk,
                    total_fare=total_fare,
                    fare_type=metadata.get("fare_type", "model_estimate"),
                    duration_type="model_estimate",
                    number_of_transfers=metadata["transfers"],
                    confidence_score=metadata.get("confidence_score", 0.8),
                    legs=legs,
                    explanation=explanation,
                    provenance=provenance_payload,
                    metrics=metrics,
                    badges=[],
                    timeline=timeline,
                    generated_at=now.isoformat(),
                    expires_at=expires.isoformat(),
                    graph_snapshot_version=self.snapshot_version,
                    routing_algorithm_version="2.0",
                )
            )

        # Assign comparative badges across all generated journeys (NO unsupported "SAFEST" badge)
        if journeys:
            fastest = min(journeys, key=lambda j: j.total_duration_minutes)
            cheapest = min(journeys, key=lambda j: j.total_fare)
            fewest_transfers = min(journeys, key=lambda j: (j.number_of_transfers, j.total_duration_minutes))

            # Top-ranked candidate by scoring engine gets RECOMMENDED
            journeys[0].badges.append(Badge(label="RECOMMENDED", color="#0F766E"))

            if fastest.id != journeys[0].id or len(journeys) == 1:
                fastest.badges.append(Badge(label="FASTEST", color="#2563EB"))
            else:
                fastest.badges.append(Badge(label="FASTEST", color="#2563EB"))

            if cheapest.total_fare < fastest.total_fare or cheapest.id == journeys[0].id:
                if not any(b.label == "CHEAPEST" for b in cheapest.badges):
                    cheapest.badges.append(Badge(label="CHEAPEST", color="#059669"))

            if fewest_transfers.number_of_transfers == 0:
                if not any(b.label == "FEWEST TRANSFERS" for b in fewest_transfers.badges):
                    fewest_transfers.badges.append(Badge(label="FEWEST TRANSFERS", color="#7C3AED"))

        return journeys

import datetime
import uuid
import networkx as nx
from typing import List, Dict, Any, Tuple, Optional, Union
from app.schemas.journey import JourneyObject, JourneyLeg, LegStop, Metric, Badge, TimelineItem
from app.services.routing.geometry import (
    GEOMETRY_SOURCE_CORRIDOR_DIRECT,
    GEOMETRY_SOURCE_OSM_ROAD_APPROX,
    OSM_ATTRIBUTION_TEXT,
    encode_polyline,
    extract_edge_coordinates,
    resolve_leg_geometry_source,
    stitch_coordinate_sequences,
)
from app.services.routing.graph_provider import ensure_multidigraph
from app.services.routing.interchanges import (
    describe_interchange_hub,
    summarize_verification_statuses,
)
from app.services.routing.path_metrics import CandidatePath, evaluate_path_metrics


MODE_DISPLAY_LABELS = {
    "walk": "Walk",
    "brt": "BRT",
    "danfo": "Danfo",
    "keke": "Keke Napep",
    "bus": "Bus",
    "shuttle": "Shuttle",
    "ferry": "Ferry",
}


class JourneyBuilder:
    def __init__(self, graph: Union[nx.DiGraph, nx.MultiDiGraph], snapshot_version: str = "v1"):
        self.graph: nx.MultiDiGraph = ensure_multidigraph(graph)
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
        tip_part = f" {leg.transfer_tip}" if (is_transfer and leg.transfer_tip) else ""
        return (
            f"{prefix} {mode_label}{route_part} at {leg.start_name}, "
            f"ride {leg.duration_minutes} min, and alight at {leg.end_name}{fare_part}.{tip_part}"
        )

    def build_journeys(
        self,
        scored_paths: List[Tuple[CandidatePath, float, Dict[str, Any]]],
        departure_time: Optional[datetime.datetime] = None,
    ) -> List[JourneyObject]:
        now = datetime.datetime.now(datetime.timezone.utc)
        base_departure = departure_time or now
        if base_departure.tzinfo is None:
            base_departure = base_departure.replace(tzinfo=datetime.timezone.utc)
        expires = now + datetime.timedelta(minutes=15)

        journeys: List[JourneyObject] = []

        for path, score, metadata in scored_paths:
            evaluated = evaluate_path_metrics(self.graph, path)
            if not evaluated.legs:
                continue

            legs: List[JourneyLeg] = []
            cursor_time = base_departure
            seen_transit = False
            prev_transit_mode: Optional[str] = None
            interchanges: List[Dict[str, Any]] = []

            for ev_leg in evaluated.legs:
                if not ev_leg.steps:
                    continue

                first_u = ev_leg.steps[0][0]
                last_v = ev_leg.steps[-1][1]
                first_u_data = self.graph.nodes[first_u]
                last_v_data = self.graph.nodes[last_v]

                coord_chunks: List[List[List[float]]] = []
                leg_sources: List[str] = []
                stops: List[LegStop] = []

                for step_idx, (u, v, _, edge_data) in enumerate(ev_leg.steps):
                    u_data = self.graph.nodes[u]
                    v_data = self.graph.nodes[v]
                    u_lat, u_lng = float(u_data.get("lat", 0.0)), float(u_data.get("lng", 0.0))
                    v_lat, v_lng = float(v_data.get("lat", 0.0)), float(v_data.get("lng", 0.0))

                    edge_coords, edge_geom_source = extract_edge_coordinates(
                        edge_data, u_lat, u_lng, v_lat, v_lng
                    )
                    coord_chunks.append(edge_coords)
                    leg_sources.append(edge_geom_source)

                    if step_idx == 0:
                        stops.append(LegStop(id=u, name=str(u_data.get("name", u)), lat=u_lat, lng=u_lng))
                    if not stops or stops[-1].id != v:
                        stops.append(LegStop(id=v, name=str(v_data.get("name", v)), lat=v_lat, lng=v_lng))

                stitched_coords = stitch_coordinate_sequences(coord_chunks)
                leg_geom_source = resolve_leg_geometry_source(leg_sources)
                leg_polyline = (
                    encode_polyline(stitched_coords)
                    if leg_geom_source != GEOMETRY_SOURCE_CORRIDOR_DIRECT and len(stitched_coords) >= 2
                    else None
                )

                wait_min = ev_leg.wait_time_minutes
                leg_dep = cursor_time + datetime.timedelta(minutes=wait_min)
                leg_arr = leg_dep + datetime.timedelta(minutes=ev_leg.duration_minutes)
                cursor_time = leg_arr

                is_transfer = seen_transit and ev_leg.mode != "walk"
                start_stop_name = str(first_u_data.get("name", first_u))
                hub_info: Optional[Dict[str, Any]] = None
                transfer_tip: Optional[str] = None
                if is_transfer:
                    hub_info = describe_interchange_hub(
                        self.graph,
                        first_u,
                        start_stop_name,
                        from_mode=prev_transit_mode,
                        to_mode=ev_leg.mode,
                    )
                    transfer_tip = hub_info.get("transfer_tip")
                    interchanges.append(
                        {
                            **hub_info,
                            "from_mode": prev_transit_mode,
                            "to_mode": ev_leg.mode,
                            "to_route": ev_leg.route_name,
                        }
                    )

                leg = JourneyLeg(
                    mode=ev_leg.mode,
                    start_name=start_stop_name,
                    end_name=str(last_v_data.get("name", last_v)),
                    start_lat=float(first_u_data.get("lat", 0.0)),
                    start_lng=float(first_u_data.get("lng", 0.0)),
                    end_lat=float(last_v_data.get("lat", 0.0)),
                    end_lng=float(last_v_data.get("lng", 0.0)),
                    departure_time=leg_dep.isoformat(),
                    arrival_time=leg_arr.isoformat(),
                    duration_minutes=ev_leg.duration_minutes,
                    distance_meters=ev_leg.distance_meters,
                    coordinates=stitched_coords,
                    polyline=leg_polyline,
                    stops=stops,
                    geometry_source=leg_geom_source,
                    route_id=ev_leg.route_id,
                    route_name=ev_leg.route_name,
                    operator=ev_leg.operator,
                    wait_time_minutes=wait_min,
                    fare_estimate=ev_leg.fare_estimate,
                    fare_type=ev_leg.fare_type,
                    duration_type="model_estimate",
                    verification_status=ev_leg.verification_status,
                    interchange_hub=hub_info,
                    transfer_tip=transfer_tip,
                )

                leg.instruction = self._build_leg_instruction(leg, is_transfer=is_transfer)
                if leg.mode != "walk":
                    seen_transit = True
                    prev_transit_mode = leg.mode

                legs.append(leg)

            if not legs:
                continue

            modes_chain = [MODE_DISPLAY_LABELS.get(leg.mode, leg.mode.upper()) for leg in legs]
            unique_modes: List[str] = []
            for m in [leg.mode for leg in legs]:
                if m not in unique_modes:
                    unique_modes.append(m)

            summary = " → ".join(modes_chain)
            origin_name = legs[0].start_name
            dest_name = legs[-1].end_name

            # Totals come strictly from the unified evaluator so scoring and display agree 100%
            total_duration = evaluated.total_duration_minutes
            total_fare = evaluated.total_fare
            total_walk = evaluated.total_walking_meters
            transfers = evaluated.transfers
            fare_type = evaluated.fare_type
            confidence_score = evaluated.confidence_score
            ver_summary = summarize_verification_statuses(evaluated.verification_statuses)
            agg_verification_status = ver_summary["verification_status"]

            fare_prefix = "₦" if fare_type == "verified" else "~₦"
            metrics = [
                Metric(type="duration", value=f"{total_duration} min", label="Est. Time"),
                Metric(type="fare", value=f"{fare_prefix}{int(round(total_fare))}", label="Est. Fare"),
                Metric(type="walk", value=f"{total_walk}m", label="Walk"),
            ]
            timeline = [TimelineItem(mode=leg.mode, duration_minutes=leg.duration_minutes) for leg in legs]

            if transfers == 0:
                transfer_text = "Direct journey with no transfers."
            elif interchanges:
                hub_names = ", ".join(dict.fromkeys(ic["stop_name"] for ic in interchanges if ic.get("stop_name")))
                transfer_text = (
                    f"{transfers} transfer{'s' if transfers > 1 else ''} via {hub_names}."
                )
            else:
                transfer_text = f"{transfers} transfer(s) along major Lagos hubs."

            if agg_verification_status == "verified" and fare_type == "verified":
                provenance_disclaimer = "Verified transit service and fare."
            elif "community_submitted" in ver_summary["verification_statuses"]:
                provenance_disclaimer = (
                    "Includes community-submitted local feeder data (not operator-verified) — confirm boarding point on arrival."
                )
            elif "unverified" in ver_summary["verification_statuses"]:
                provenance_disclaimer = (
                    "Includes unverified transit feed segments — confirm route availability before boarding."
                )
            elif fare_type == "verified":
                provenance_disclaimer = "Estimated schedule with verified fare."
            else:
                provenance_disclaimer = "Estimated corridor routes, fares, and travel times."

            explanation = f"{transfer_text} {provenance_disclaimer}"

            geometry_sources = sorted({leg.geometry_source for leg in legs})
            uses_osm_geometry = any(
                leg.geometry_source in (GEOMETRY_SOURCE_OSM_ROAD_APPROX, "mixed")
                for leg in legs
            )
            provenance_payload: Dict[str, Any] = {
                "graph_snapshot_version": self.snapshot_version,
                "fare_type": fare_type,
                "duration_type": "model_estimate",
                "verification_status": agg_verification_status,
                "verification_statuses": ver_summary["verification_statuses"],
                "verification_summary": ver_summary["verification_summary"],
                "geometry_sources": geometry_sources,
            }
            if interchanges:
                provenance_payload["interchanges"] = interchanges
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
                    fare_type=fare_type,
                    duration_type="model_estimate",
                    verification_status=agg_verification_status,
                    number_of_transfers=transfers,
                    confidence_score=confidence_score,
                    legs=legs,
                    explanation=explanation,
                    provenance=provenance_payload,
                    metrics=metrics,
                    badges=[],
                    timeline=timeline,
                    generated_at=now.isoformat(),
                    expires_at=expires.isoformat(),
                    graph_snapshot_version=self.snapshot_version,
                    routing_algorithm_version="2.1",
                )
            )

        # Assign comparative badges across all generated journeys (NO unsupported "SAFEST" badge)
        if journeys:
            fastest = min(journeys, key=lambda j: j.total_duration_minutes)
            cheapest = min(journeys, key=lambda j: (j.total_fare, j.total_duration_minutes))
            fewest_transfers = min(journeys, key=lambda j: (j.number_of_transfers, j.total_duration_minutes))

            # Top-ranked candidate by scoring engine gets RECOMMENDED
            journeys[0].badges.append(Badge(label="RECOMMENDED", color="#0F766E"))
            fastest.badges.append(Badge(label="FASTEST", color="#2563EB"))

            if cheapest.total_fare < fastest.total_fare or cheapest.id == journeys[0].id:
                if not any(b.label == "CHEAPEST" for b in cheapest.badges):
                    cheapest.badges.append(Badge(label="CHEAPEST", color="#059669"))

            if fewest_transfers.number_of_transfers == 0:
                if not any(b.label == "FEWEST TRANSFERS" for b in fewest_transfers.badges):
                    fewest_transfers.badges.append(Badge(label="FEWEST TRANSFERS", color="#7C3AED"))

        return journeys

import json
from app.models.transit import BusStop
from app.models.base import make_wkt_point
from app.services.pipeline.adapters import CustomCSVAdapter, GTFSAdapter, CustomJSONAdapter
from app.services.pipeline.importer import TransitImporter
from app.services.graph.builder import TransitGraphBuilder
from app.services.graph.quality import GraphQualityAssessor
import networkx as nx


def test_csv_adapter_and_verified_record_conflict_protection(db_session):
    # Pre-insert a verified stop that must NOT be silently overwritten by unverified CSV
    verified_stop = BusStop(
        id="stop-cms",
        name="CMS Verified Terminal",
        latitude=6.4531,
        longitude=3.3889,
        geom=make_wkt_point(3.3889, 6.4531),
        status="active",
        verification_status="verified",
        confidence_score=1.0,
    )
    db_session.add(verified_stop)
    db_session.commit()

    csv_bundle = json.dumps(
        {
            "stops": (
                "id,name,lat,lng,administrative_area,stop_type,verification_status,aliases\n"
                "stop-cms,CMS Unverified Overwrite,6.4500,3.3800,Lagos Island,terminal,unverified,Marina\n"
                "stop-yaba,Yaba Terminal,6.5095,3.3711,Lagos Mainland,terminal,estimated,Yaba|Tejuosho\n"
            ),
            "routes": (
                "id,code,name,transport_type,operating_hours_start,operating_hours_end,frequency_minutes\n"
                "rt-yaba-cms,DF-1,Yaba to CMS Danfo,danfo,05:30,22:30,10\n"
            ),
            "edges": (
                "origin_stop_id,dest_stop_id,route_id,transport_type,distance_meters,duration_minutes,base_cost\n"
                "stop-yaba,stop-cms,rt-yaba-cms,danfo,7500,22,300\n"
            ),
        }
    )

    importer = TransitImporter(db_session, CustomCSVAdapter())
    report = importer.import_data_with_report(csv_bundle, "csv_field_upload")
    assert report["success"] is True
    assert report["conflicts_detected"] == 1

    # Verified stop name & coords must remain intact!
    refreshed = db_session.query(BusStop).filter(BusStop.id == "stop-cms").first()
    assert refreshed.name == "CMS Verified Terminal"
    assert refreshed.latitude == 6.4531


def test_gtfs_adapter_and_graph_compilation(db_session):
    gtfs_files = {
        "agency.txt": "agency_id,agency_name,agency_url\nlagferry,LAGFERRY,https://lagosferries.com\n",
        "calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\ndaily,1,1,1,1,1,1,1,20260101,20261231\n",
        "stops.txt": "stop_id,stop_name,stop_lat,stop_lon,location_type\njetty-cms,CMS Jetty,6.4490,3.3905,1\njetty-ikorodu,Ikorodu Terminal Jetty,6.5978,3.4890,1\n",
        "routes.txt": "route_id,agency_id,route_short_name,route_long_name,route_type\nferry-1,lagferry,F1,CMS - Ikorodu Ferry,4\n",
        "trips.txt": "route_id,service_id,trip_id\nferry-1,daily,trip-1\n",
        "stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\ntrip-1,08:00:00,08:00:00,jetty-cms,1\ntrip-1,08:35:00,08:35:00,jetty-ikorodu,2\n",
        "frequencies.txt": "trip_id,start_time,end_time,headway_secs\ntrip-1,07:00:00,19:00:00,1800\n",
    }

    importer = TransitImporter(db_session, GTFSAdapter())
    report = importer.import_data_with_report(gtfs_files, "lagos_ferries_gtfs")
    assert report["success"] is True
    assert report["records_imported"] >= 4

    snapshot = TransitGraphBuilder(db_session).build_and_snapshot("lagos_ferries_gtfs")
    assert snapshot.status == "Draft"
    assert snapshot.graph_statistics["nodes"] == 2
    assert snapshot.graph_statistics["edges"] == 1

    G = nx.read_graphml(snapshot.serialized_artifact_path)
    quality = GraphQualityAssessor.assess_graph(G)
    assert quality["status"] == "VALID"

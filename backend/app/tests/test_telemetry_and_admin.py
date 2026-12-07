from app.core import security as security_mod
from app.models.operations import TelemetryRecord
from app.models.user import User


def test_telemetry_batch_strips_raw_gps_and_persists(client, db_session):
    resp = client.post(
        "/api/v1/telemetry/batch",
        json={
            "events": [
                {
                    "schema_version": "1.0.0",
                    "app_version": "1.0.0",
                    "build_number": "100",
                    "platform": "android",
                    "device_model": "Pixel 8",
                    "os_version": "14",
                    "trace_id": "trace-abc",
                    "session_id": "sess-001",
                    "event_type": "ROUTE_DEVIATED",
                    "timestamp": "2026-12-04T12:00:00Z",
                    "data": {
                        "distance_from_route_meters": 180,
                        "latitude": 6.5244,
                        "longitude": 3.3792,
                        "nested": {"lat": 6.5, "lng": 3.4, "health_score": 85},
                    },
                }
            ],
            "logs": [],
        },
    )
    assert resp.status_code == 202
    records = db_session.query(TelemetryRecord).all()
    assert len(records) == 1
    payload = records[0].payload
    assert payload["distance_from_route_meters"] == 180
    assert "latitude" not in payload
    assert "longitude" not in payload
    assert "lat" not in payload["nested"]
    assert payload["nested"]["health_score"] == 85


def test_admin_cms_endpoints_end_to_end(client, db_session, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "RYDR_ADMIN_API_KEY", "test-admin-key-cms")
    admin_headers = {"X-Rydr-Admin-Key": "test-admin-key-cms"}

    # Seed Lagos curated baseline via API
    seed_resp = client.post(
        "/api/v1/admin/graph/seed-lagos?auto_build_and_activate=true",
        headers=admin_headers,
    )
    assert seed_resp.status_code == 200
    assert seed_resp.json()["activated_snapshot_id"] is not None

    # Overview & Data Quality & Map Topology
    overview = client.get("/api/v1/admin/overview", headers=admin_headers)
    assert overview.status_code == 200
    assert overview.json()["data"]["active_stops"] == 24

    quality = client.get("/api/v1/admin/quality", headers=admin_headers)
    assert quality.status_code == 200
    assert quality.json()["data"]["totals"]["stops"] == 24
    assert quality.json()["data"]["issues"]["missing_coordinates_count"] == 0

    topo = client.get("/api/v1/admin/map/topology", headers=admin_headers)
    assert topo.status_code == 200
    assert len(topo.json()["data"]["stops"]) == 24
    assert len(topo.json()["data"]["edges"]) > 20

    # Users CRUD
    u = User(firebase_uid="u-ops-1", email="ops@rydr.ng", full_name="Ada Operations", role="operator")
    db_session.add(u)
    db_session.commit()
    db_session.refresh(u)

    users = client.get("/api/v1/admin/users?q=Ada", headers=admin_headers)
    assert users.status_code == 200
    assert len(users.json()["data"]) == 1

    upd = client.patch(
        f"/api/v1/admin/users/{u.id}",
        json={"role": "supervisor", "status": "active"},
        headers=admin_headers,
    )
    assert upd.status_code == 200
    assert upd.json()["data"]["role"] == "supervisor"

    # Incidents CRUD
    inc = client.post(
        "/api/v1/admin/incidents",
        json={"title": "Third Mainland Bridge Traffic", "severity": "High", "affected_route_ids": ["bus-oshodi-ajah"]},
        headers=admin_headers,
    )
    assert inc.status_code == 200
    inc_id = inc.json()["data"]["id"]

    resolve = client.patch(
        f"/api/v1/admin/incidents/{inc_id}",
        json={"status": "Resolved"},
        headers=admin_headers,
    )
    assert resolve.status_code == 200
    assert resolve.json()["data"]["status"] == "Resolved"

    # Schedules & Settings
    cal = client.post(
        "/api/v1/admin/schedules/calendars",
        json={"code": "hol-2026", "name": "Public Holidays 2026"},
        headers=admin_headers,
    )
    assert cal.status_code == 200

    setting_put = client.put(
        "/api/v1/admin/settings/route_expiry_minutes",
        json={"value": 20, "category": "routing", "updated_by": "ops@rydr.ng"},
        headers=admin_headers,
    )
    assert setting_put.status_code == 200
    settings_list = client.get("/api/v1/admin/settings", headers=admin_headers).json()["data"]
    assert any(s["key"] == "route_expiry_minutes" and s["value"] == 20 for s in settings_list)

    # Search returns real non-zero Lagos coordinates without admin key!
    search_resp = client.get("/api/v1/search?q=oshodi")
    assert search_resp.status_code == 200
    suggestions = search_resp.json()["data"]["suggestions"]
    assert len(suggestions) >= 1
    assert suggestions[0]["latitude"] != 0.0
    assert suggestions[0]["longitude"] != 0.0

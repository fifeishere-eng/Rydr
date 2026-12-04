def test_health_ready_live_checks(client):
    health = client.get("/health")
    assert health.status_code == 200
    assert health.json()["success"] is True
    assert health.json()["data"]["service"] == "Rydr API"

    ready = client.get("/ready")
    assert ready.status_code == 200
    assert ready.json()["success"] is True
    assert ready.json()["data"]["database"] == "connected"

    live = client.get("/live")
    assert live.status_code == 200
    assert live.json()["data"]["status"] == "live"


def test_sync_and_get_and_update_me(client):
    sync_resp = client.post(
        "/api/v1/auth/sync",
        json={
            "firebase_uid": "test-firebase-uid",
            "email": "test@rydr.ng",
            "full_name": "Tunde Adeyemi",
            "auth_provider": "google.com",
            "is_guest": False,
        },
    )
    assert sync_resp.status_code == 200
    assert sync_resp.json()["success"] is True
    assert sync_resp.json()["data"]["email"] == "test@rydr.ng"

    me_resp = client.get("/api/v1/auth/me")
    assert me_resp.status_code == 200
    assert me_resp.json()["data"]["full_name"] == "Tunde Adeyemi"

    patch_resp = client.patch("/api/v1/auth/me", json={"onboarding_completed": True})
    assert patch_resp.status_code == 200
    assert patch_resp.json()["data"]["onboarding_completed"] is True


def test_create_and_upgrade_guest(client):
    guest_resp = client.post("/api/v1/auth/guest")
    assert guest_resp.status_code == 200
    guest = guest_resp.json()["data"]
    assert guest["is_guest"] is True

    upgrade_resp = client.post(
        "/api/v1/auth/upgrade",
        json={
            "old_guest_id": guest["id"],
            "new_firebase_uid": "upgraded-uid-001",
            "email": "upgraded@rydr.ng",
            "full_name": "Upgraded Commuter",
            "auth_provider": "email",
        },
    )
    assert upgrade_resp.status_code == 200
    assert upgrade_resp.json()["data"]["is_guest"] is False
    assert upgrade_resp.json()["data"]["email"] == "upgraded@rydr.ng"

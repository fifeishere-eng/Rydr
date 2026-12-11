from fastapi.testclient import TestClient

from app.main import app
from app.core.database import get_db
from app.core import security as security_mod
from app.models.journey import Journey
from app.models.location import RecentDestination, SavedLocation
from app.models.search import SearchHistory
from app.models.user import User
from app.services.routing.graph_provider import get_graph_provider


def _make_real_security_client(db_session):
    """Build a TestClient that overrides ONLY get_db — keeping real Firebase token verification active."""

    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    app.dependency_overrides.clear()
    app.dependency_overrides[get_db] = override_get_db
    get_graph_provider().clear()
    return TestClient(app)


def test_sync_and_upgrade_require_authenticated_firebase_token(db_session, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "ENVIRONMENT", "production")

    class _RejectingFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            if "expired" in token:
                raise ValueError("Token expired")
            raise ValueError("Invalid token signature")

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _RejectingFirebaseAuth())

    with _make_real_security_client(db_session) as client:
        try:
            # Missing Authorization header -> 401
            assert (
                client.post(
                    "/api/v1/auth/sync",
                    json={"firebase_uid": "forged-uid", "email": "fake@rydr.ng"},
                ).status_code
                == 401
            )
            assert (
                client.post(
                    "/api/v1/auth/upgrade",
                    json={"old_guest_id": "guest-1", "new_firebase_uid": "forged-uid"},
                ).status_code
                == 401
            )

            # Invalid token -> 401
            bad_headers = {"Authorization": "Bearer tampered.jwt.token"}
            assert (
                client.post(
                    "/api/v1/auth/sync",
                    json={"email": "fake@rydr.ng"},
                    headers=bad_headers,
                ).status_code
                == 401
            )
            assert (
                client.post(
                    "/api/v1/auth/upgrade",
                    json={"old_guest_id": "guest-1"},
                    headers=bad_headers,
                ).status_code
                == 401
            )

            # Expired token -> 401 with expiration detail
            exp_resp = client.post(
                "/api/v1/auth/sync",
                json={"email": "fake@rydr.ng"},
                headers={"Authorization": "Bearer expired.jwt.token"},
            )
            assert exp_resp.status_code == 401
            assert "expired" in exp_resp.text.lower()

            # Disallowed dev: token -> 401
            assert (
                client.post(
                    "/api/v1/auth/sync",
                    json={},
                    headers={"Authorization": "Bearer dev:attacker:passenger"},
                ).status_code
                == 401
            )

            # Guest endpoint stays accessible without authentication
            guest_resp = client.post("/api/v1/auth/guest")
            assert guest_resp.status_code == 200
            assert guest_resp.json()["data"]["is_guest"] is True
        finally:
            app.dependency_overrides.clear()


def test_sync_and_upgrade_derive_uid_from_verified_token_not_untrusted_body(
    db_session, monkeypatch
):
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "FIREBASE_PROJECT_ID", "rydr-2f9b9")

    class _MockFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            if token == "valid-token-user-a":
                return {
                    "uid": "verified-uid-alpha",
                    "aud": "rydr-2f9b9",
                    "email": "alpha@rydr.ng",
                    "email_verified": True,
                    "name": "Alpha Commuter",
                    "firebase": {"sign_in_provider": "password"},
                }
            if token == "valid-token-user-b":
                return {
                    "uid": "verified-uid-beta",
                    "aud": "rydr-2f9b9",
                    "email": "beta@rydr.ng",
                    "email_verified": True,
                    "name": "Beta Commuter",
                    "firebase": {"sign_in_provider": "google.com"},
                }
            if token == "wrong-project-token":
                return {
                    "uid": "wrong-proj-uid",
                    "aud": "other-firebase-project",
                    "email": "other@example.com",
                }
            raise ValueError("Invalid token")

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _MockFirebaseAuth())

    with _make_real_security_client(db_session) as client:
        try:
            # Token issued for wrong Firebase project audience must be rejected (401)
            wrong_proj_resp = client.post(
                "/api/v1/auth/sync",
                json={"firebase_uid": "victim-uid"},
                headers={"Authorization": "Bearer wrong-project-token"},
            )
            assert wrong_proj_resp.status_code == 401

            # Attacker sends victim UID & spoofed email in body while authenticating as User A
            sync_resp = client.post(
                "/api/v1/auth/sync",
                json={
                    "firebase_uid": "victim-uid-should-be-ignored",
                    "email": "victim@rydr.ng",
                    "full_name": "Alpha Commuter",
                    "auth_provider": "email",
                },
                headers={"Authorization": "Bearer valid-token-user-a"},
            )
            assert sync_resp.status_code == 200
            data = sync_resp.json()["data"]
            assert data["firebase_uid"] == "verified-uid-alpha"
            assert data["email"] == "alpha@rydr.ng"
            assert data["auth_provider"] == "password"
            assert (
                db_session.query(User)
                .filter(User.firebase_uid == "victim-uid-should-be-ignored")
                .first()
                is None
            )

            # Create guest with saved place, recent destination, journey, and search history
            guest = client.post("/api/v1/auth/guest").json()["data"]
            guest_id = guest["id"]
            db_session.add_all(
                [
                    SavedLocation(
                        id="guest-saved-home",
                        user_id=guest_id,
                        name="Home",
                        address="14 Admiralty Way, Lekki",
                        latitude=6.4475,
                        longitude=3.4625,
                    ),
                    RecentDestination(
                        id="guest-recent-oshodi",
                        user_id=guest_id,
                        address="Oshodi Interchange",
                        latitude=6.5568,
                        longitude=3.3488,
                    ),
                    Journey(
                        id="guest-journey-1",
                        user_id=guest_id,
                        origin_address="Ikeja",
                        destination_address="VI",
                        status="COMPLETED",
                    ),
                    SearchHistory(
                        id="guest-hist-1",
                        user_id=guest_id,
                        query_text="CMS",
                        result_source="local",
                    ),
                ]
            )
            db_session.commit()

            # Upgrade guest with User B token while passing untrusted new_firebase_uid -> verified UID Beta wins
            upgrade_resp = client.post(
                "/api/v1/auth/upgrade",
                json={
                    "old_guest_id": guest_id,
                    "new_firebase_uid": "victim-upgrade-uid",
                    "email": "spoofed@evil.ng",
                    "full_name": "Beta Commuter",
                },
                headers={"Authorization": "Bearer valid-token-user-b"},
            )
            assert upgrade_resp.status_code == 200
            upgraded = upgrade_resp.json()["data"]
            assert upgraded["id"] == guest_id
            assert upgraded["firebase_uid"] == "verified-uid-beta"
            assert upgraded["email"] == "beta@rydr.ng"
            assert upgraded["auth_provider"] == "google.com"
            assert upgraded["is_guest"] is False

            # Guest-owned saved place and journey history stay intact on upgraded account
            dash_resp = client.get(
                "/api/v1/dashboard/summary",
                headers={"Authorization": "Bearer valid-token-user-b"},
            )
            assert dash_resp.status_code == 200
            assert len(dash_resp.json()["data"]["saved_locations"]) == 1
            assert dash_resp.json()["data"]["saved_locations"][0]["name"] == "Home"
        finally:
            app.dependency_overrides.clear()


def test_upgrade_guest_merges_into_existing_firebase_account_without_data_loss(
    db_session, monkeypatch
):
    """If a guest signs into an already-registered Firebase account, guest records merge cleanly."""
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)

    existing_user = User(
        id="existing-user-id",
        firebase_uid="existing-fb-uid",
        email="returning@rydr.ng",
        full_name="Returning User",
        is_guest=False,
        onboarding_completed=False,
    )
    db_session.add(existing_user)
    db_session.add(
        SavedLocation(
            id="existing-work",
            user_id="existing-user-id",
            name="Work",
            address="Victoria Island",
            latitude=6.4281,
            longitude=3.4219,
        )
    )
    db_session.commit()

    class _ReturningUserAuth:
        @staticmethod
        def verify_id_token(_token: str):
            return {
                "uid": "existing-fb-uid",
                "email": "returning@rydr.ng",
                "firebase": {"sign_in_provider": "password"},
            }

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _ReturningUserAuth())

    with _make_real_security_client(db_session) as client:
        try:
            guest = client.post("/api/v1/auth/guest").json()["data"]
            guest_id = guest["id"]
            db_session.add(
                SavedLocation(
                    id="guest-new-home",
                    user_id=guest_id,
                    name="Home",
                    address="Yaba",
                    latitude=6.5095,
                    longitude=3.3711,
                )
            )
            db_session.add(
                Journey(
                    id="guest-trip-merge",
                    user_id=guest_id,
                    origin_address="Yaba",
                    destination_address="VI",
                    status="COMPLETED",
                )
            )
            db_session.commit()

            resp = client.post(
                "/api/v1/auth/upgrade",
                json={"old_guest_id": guest_id},
                headers={"Authorization": "Bearer valid-existing-token"},
            )
            assert resp.status_code == 200
            merged_user = resp.json()["data"]
            assert merged_user["id"] == "existing-user-id"
            assert merged_user["firebase_uid"] == "existing-fb-uid"

            places = (
                db_session.query(SavedLocation)
                .filter(SavedLocation.user_id == "existing-user-id")
                .all()
            )
            assert sorted(p.name for p in places) == ["Home", "Work"]
            assert (
                db_session.query(Journey)
                .filter(Journey.user_id == "existing-user-id")
                .count()
                == 1
            )
            assert db_session.query(User).filter(User.id == guest_id).first() is None
        finally:
            app.dependency_overrides.clear()


def test_sync_safely_migrates_verified_legacy_dev_account_without_data_loss(
    db_session, monkeypatch
):
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "FIREBASE_PROJECT_ID", "rydr-2f9b9")

    legacy_user = User(
        id="legacy-dev-id-1",
        firebase_uid="user_ada_rydr_ng",
        email="Ada.Legacy@rydr.ng",
        full_name="Ada Legacy",
        is_guest=False,
        auth_provider="email",
        onboarding_completed=True,
        status="active",
    )
    db_session.add(legacy_user)
    db_session.flush()
    db_session.add(
        SavedLocation(
            user_id="legacy-dev-id-1",
            name="Home",
            address="12 Bourdillon Road, Ikoyi",
            city="Lagos",
            latitude=6.4474,
            longitude=3.4342,
        )
    )
    db_session.add(
        Journey(
            user_id="legacy-dev-id-1",
            origin_address="Ikoyi",
            destination_address="CMS",
        )
    )
    db_session.commit()

    class _MockFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            assert token == "verified-legacy-migration-token"
            return {
                "uid": "fb-real-uid-ada",
                "aud": "rydr-2f9b9",
                "email": "ada.legacy@rydr.ng",
                "email_verified": True,
                "name": "Ada Legacy Firebase",
                "firebase": {"sign_in_provider": "password"},
            }

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _MockFirebaseAuth())

    with _make_real_security_client(db_session) as client:
        try:
            resp = client.post(
                "/api/v1/auth/sync",
                json={"email": "ada.legacy@rydr.ng", "full_name": "Ada Legacy Firebase"},
                headers={"Authorization": "Bearer verified-legacy-migration-token"},
            )
            assert resp.status_code == 200
            migrated = resp.json()["data"]
            assert migrated["id"] == "legacy-dev-id-1"
            assert migrated["firebase_uid"] == "fb-real-uid-ada"
            assert migrated["onboarding_completed"] is True
            assert migrated["email"] == "ada.legacy@rydr.ng"

            assert (
                db_session.query(SavedLocation)
                .filter(SavedLocation.user_id == "legacy-dev-id-1")
                .count()
                == 1
            )
            assert (
                db_session.query(Journey)
                .filter(Journey.user_id == "legacy-dev-id-1")
                .count()
                == 1
            )
        finally:
            app.dependency_overrides.clear()


def test_sync_rejects_email_collision_when_ownership_unverified(db_session, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "FIREBASE_PROJECT_ID", "rydr-2f9b9")

    existing_legacy = User(
        id="legacy-victim-id",
        firebase_uid="dev:victim-legacy",
        email="victim@rydr.ng",
        full_name="Legacy Victim",
        is_guest=False,
        auth_provider="dev",
        status="active",
    )
    db_session.add(existing_legacy)
    db_session.commit()

    class _MockFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            return {
                "uid": "fb-unverified-attacker",
                "aud": "rydr-2f9b9",
                "email": "victim@rydr.ng",
                "email_verified": False,
                "name": "Attacker",
                "firebase": {"sign_in_provider": "password"},
            }

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _MockFirebaseAuth())

    with _make_real_security_client(db_session) as client:
        try:
            resp = client.post(
                "/api/v1/auth/sync",
                json={"email": "victim@rydr.ng"},
                headers={"Authorization": "Bearer unverified-claim-token"},
            )
            assert resp.status_code == 409
            body = resp.json()
            assert body["error"]["code"] == "EMAIL_OWNERSHIP_UNVERIFIED"

            refreshed = db_session.query(User).filter(User.id == "legacy-victim-id").first()
            assert refreshed.firebase_uid == "dev:victim-legacy"
        finally:
            app.dependency_overrides.clear()


def test_sync_rejects_email_collision_against_real_firebase_or_suspended_account(
    db_session, monkeypatch
):
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "FIREBASE_PROJECT_ID", "rydr-2f9b9")

    real_account = User(
        id="real-firebase-user-1",
        firebase_uid="fb-original-real-uid",
        email="real@rydr.ng",
        full_name="Real Firebase Owner",
        is_guest=False,
        auth_provider="google.com",
        status="active",
    )
    suspended_legacy = User(
        id="suspended-legacy-1",
        firebase_uid="user_suspended",
        email="suspended@rydr.ng",
        full_name="Suspended Legacy",
        is_guest=False,
        auth_provider="email",
        status="suspended",
    )
    db_session.add_all([real_account, suspended_legacy])
    db_session.commit()

    class _MockFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            if token == "collide-real-token":
                return {
                    "uid": "fb-different-password-uid",
                    "aud": "rydr-2f9b9",
                    "email": "real@rydr.ng",
                    "email_verified": True,
                    "firebase": {"sign_in_provider": "password"},
                }
            return {
                "uid": "fb-new-uid-for-suspended",
                "aud": "rydr-2f9b9",
                "email": "suspended@rydr.ng",
                "email_verified": True,
                "firebase": {"sign_in_provider": "password"},
            }

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _MockFirebaseAuth())

    with _make_real_security_client(db_session) as client:
        try:
            real_resp = client.post(
                "/api/v1/auth/sync",
                json={"email": "real@rydr.ng"},
                headers={"Authorization": "Bearer collide-real-token"},
            )
            assert real_resp.status_code == 409
            assert real_resp.json()["error"]["code"] == "EMAIL_ACCOUNT_CONFLICT"

            susp_resp = client.post(
                "/api/v1/auth/sync",
                json={"email": "suspended@rydr.ng"},
                headers={"Authorization": "Bearer collide-suspended-token"},
            )
            assert susp_resp.status_code == 409
            assert susp_resp.json()["error"]["code"] == "EMAIL_ACCOUNT_CONFLICT"

            # Neither account's UID was overwritten
            assert (
                db_session.query(User)
                .filter(User.id == "real-firebase-user-1")
                .first()
                .firebase_uid
                == "fb-original-real-uid"
            )
            assert (
                db_session.query(User)
                .filter(User.id == "suspended-legacy-1")
                .first()
                .firebase_uid
                == "user_suspended"
            )
        finally:
            app.dependency_overrides.clear()


def test_upgrade_handles_email_collision_safely(db_session, monkeypatch):
    monkeypatch.setattr(security_mod.settings, "ALLOW_DEV_AUTH_HEADER", False)
    monkeypatch.setattr(security_mod.settings, "FIREBASE_PROJECT_ID", "rydr-2f9b9")

    class _MockFirebaseAuth:
        @staticmethod
        def verify_id_token(token: str):
            if token == "upgrade-real-conflict-token":
                return {
                    "uid": "fb-upgrade-attacker",
                    "aud": "rydr-2f9b9",
                    "email": "taken@rydr.ng",
                    "email_verified": True,
                    "firebase": {"sign_in_provider": "password"},
                }
            return {
                "uid": "fb-upgraded-legacy-uid",
                "aud": "rydr-2f9b9",
                "email": "legacy.upgrade@rydr.ng",
                "email_verified": True,
                "name": "Upgraded Legacy User",
                "firebase": {"sign_in_provider": "password"},
            }

    monkeypatch.setattr(security_mod, "FIREBASE_AVAILABLE", True)
    monkeypatch.setattr(security_mod, "firebase_auth", _MockFirebaseAuth())

    with _make_real_security_client(db_session) as client:
        try:
            # 1. Conflict against active real Firebase account returns 409 and keeps guest untouched
            guest_1 = client.post("/api/v1/auth/guest").json()["data"]
            real_taken = User(
                id="real-taken-id",
                firebase_uid="fb-real-taken-uid",
                email="taken@rydr.ng",
                full_name="Existing Real Account",
                is_guest=False,
                auth_provider="google.com",
                status="active",
            )
            db_session.add(real_taken)
            db_session.add(
                SavedLocation(
                    user_id=guest_1["id"],
                    name="Market",
                    address="Balogun Market",
                    city="Lagos",
                    latitude=6.453,
                    longitude=3.384,
                )
            )
            db_session.commit()

            conflict_resp = client.post(
                "/api/v1/auth/upgrade",
                json={"old_guest_id": guest_1["id"]},
                headers={"Authorization": "Bearer upgrade-real-conflict-token"},
            )
            assert conflict_resp.status_code == 409
            assert conflict_resp.json()["error"]["code"] == "EMAIL_ACCOUNT_CONFLICT"
            assert db_session.query(User).filter(User.id == guest_1["id"]).first() is not None

            # 2. Verified legacy dev account allows safe migration AND preserves both accounts' saved places
            guest_2 = client.post("/api/v1/auth/guest").json()["data"]
            legacy_target = User(
                id="legacy-dev-upgrade-id",
                firebase_uid="dev-legacy-2",
                email="legacy.upgrade@rydr.ng",
                full_name="Legacy Owner",
                is_guest=False,
                auth_provider="dev",
                onboarding_completed=True,
                status="active",
            )
            db_session.add(legacy_target)
            db_session.flush()
            db_session.add(
                SavedLocation(
                    user_id="legacy-dev-upgrade-id",
                    name="Office",
                    address="Adeola Odeku, VI",
                    city="Lagos",
                    latitude=6.4281,
                    longitude=3.4219,
                )
            )
            db_session.add(
                SavedLocation(
                    user_id=guest_2["id"],
                    name="Shop",
                    address="Yaba Market",
                    city="Lagos",
                    latitude=6.516,
                    longitude=3.372,
                )
            )
            db_session.commit()

            ok_resp = client.post(
                "/api/v1/auth/upgrade",
                json={"old_guest_id": guest_2["id"]},
                headers={"Authorization": "Bearer upgrade-legacy-ok-token"},
            )
            assert ok_resp.status_code == 200
            upgraded = ok_resp.json()["data"]
            assert upgraded["id"] == "legacy-dev-upgrade-id"
            assert upgraded["firebase_uid"] == "fb-upgraded-legacy-uid"

            merged_places = (
                db_session.query(SavedLocation)
                .filter(SavedLocation.user_id == "legacy-dev-upgrade-id")
                .all()
            )
            assert sorted(p.name for p in merged_places) == ["Office", "Shop"]
            assert db_session.query(User).filter(User.id == guest_2["id"]).first() is None
        finally:
            app.dependency_overrides.clear()


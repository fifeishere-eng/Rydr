from app.models.user import User
from app.models.location import SavedLocation, RecentDestination
from app.models.journey import Journey


def test_get_dashboard_summary(client, db_session):
    user = User(firebase_uid="test-firebase-uid", email="test@rydr.ng", full_name="Lagos Rider")
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)

    db_session.add(
        SavedLocation(user_id=user.id, name="Work", address="Victoria Island", latitude=6.4281, longitude=3.4219)
    )
    db_session.add(
        RecentDestination(user_id=user.id, address="CMS Terminal", latitude=6.4531, longitude=3.3889)
    )
    db_session.add(
        Journey(
            user_id=user.id,
            origin_address="Yaba Bus Terminal",
            destination_address="CMS Bus Terminal",
            status="ACTIVE",
        )
    )
    db_session.commit()

    response = client.get("/api/v1/dashboard/summary")
    assert response.status_code == 200
    data = response.json()
    assert data["success"] is True
    assert len(data["data"]["active_journeys"]) == 1
    assert len(data["data"]["saved_locations"]) == 1
    assert len(data["data"]["recent_destinations"]) == 1

from app.models.transit import BusStop
from app.models.base import make_wkt_point
from app.services.location_service import LocationService


def test_reverse_geocode():
    service = LocationService(db=None)
    res = service._reverse_geocode(6.5244, 3.3792)
    assert "6.5244" in res
    assert "3.3792" in res


def test_confidence_score():
    service = LocationService(db=None)
    assert service._calculate_confidence(10.0) == 95.0
    assert service._calculate_confidence(300.0) == 0.0


def test_resolve_origin_snaps_to_nearest_bus_stop(db_session):
    stop = BusStop(
        id="stop-yaba",
        name="Yaba Bus Terminal",
        administrative_area="Lagos Mainland",
        latitude=6.5095,
        longitude=3.3711,
        geom=make_wkt_point(3.3711, 6.5095),
        status="active",
    )
    db_session.add(stop)
    db_session.commit()

    service = LocationService(db=db_session)
    # Within ~200m of Yaba -> snaps
    snapped = service.resolve_origin(6.5105, 3.3715, accuracy=12.0)
    assert snapped.snapped is True
    assert snapped.bus_stop_id == "stop-yaba"
    assert snapped.name == "Yaba Bus Terminal"

    # Far away (Lekki) -> custom origin
    custom = service.resolve_origin(6.4474, 3.4723, accuracy=15.0)
    assert custom.snapped is False
    assert custom.type == "Custom"

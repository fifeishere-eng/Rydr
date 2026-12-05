import importlib.util
import pathlib
from unittest.mock import MagicMock

import pytest
from sqlalchemy import Column, MetaData, String, Table, create_engine
from sqlalchemy.dialects import postgresql, sqlite
from sqlalchemy.schema import CreateTable
from sqlalchemy.types import UserDefinedType

from app.models import base as base_mod
from app.models.base import GeoPoint, make_wkt_point
from app.models.transit import BusStop


class _StrictGeoAlchemy0152Geometry(UserDefinedType):
    """
    Mirrors GeoAlchemy2 0.15.2 Geometry.__init__ supported parameters strictly
    (rejecting unsupported kwargs such as `management`).
    """

    cache_ok = True

    def __init__(
        self,
        geometry_type="GEOMETRY",
        srid=-1,
        dimension=None,
        spatial_index=True,
        use_N_D_index=False,
        use_typmod=None,
        from_text=None,
        name=None,
        nullable=True,
        _spatial_index_reflected=None,
    ):
        self.geometry_type = geometry_type
        self.srid = srid
        self.dimension = dimension or 2
        self.spatial_index = spatial_index
        self.use_N_D_index = use_N_D_index
        self.use_typmod = True if use_typmod is None else use_typmod
        self.from_text = from_text or "ST_GeomFromEWKT"
        self.name = name or "geometry"
        self.nullable = nullable
        self._spatial_index_reflected = _spatial_index_reflected

    def get_col_spec(self, **kw):
        return f"geometry({self.geometry_type},{self.srid})"


def _load_initial_migration_module():
    mig_path = (
        pathlib.Path(__file__).resolve().parents[2]
        / "alembic"
        / "versions"
        / "0001_initial_rydr_schema.py"
    )
    spec = importlib.util.spec_from_file_location("rydr_mig_0001", mig_path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


def test_geopoint_exposes_geoalchemy2_ddl_listener_attributes(monkeypatch):
    """
    Regression test for:
      AttributeError: 'Text' object has no attribute 'spatial_index'
    triggered in geoalchemy2/admin/dialects/postgresql.py during op.create_table('bus_stops').
    """
    pg_dialect = postgresql.dialect()
    col = BusStop.__table__.c.geom

    # Reproduces GeoAlchemy2's postgresql.after_create check directly on col.type
    assert col.type.spatial_index is False
    assert col.type.use_N_D_index is False
    assert col.type.use_typmod is True
    assert col.type.geometry_type == "POINT"
    assert col.type.srid == 4326
    assert col.type.dimension == 2

    # Verify GeoPoint.load_dialect_impl works with GeoAlchemy2 0.15.2's strict Geometry signature
    monkeypatch.setattr(base_mod, "GEOALCHEMY2_AVAILABLE", True)
    monkeypatch.setattr(base_mod, "_GeoAlchemyGeometry", _StrictGeoAlchemy0152Geometry)

    impl = col.type.load_dialect_impl(pg_dialect)
    assert isinstance(impl, _StrictGeoAlchemy0152Geometry)
    assert impl.geometry_type == "POINT"
    assert impl.srid == 4326
    assert impl.spatial_index is False

    # Compile CREATE TABLE DDL for PostgreSQL and confirm PostGIS POINT SRID 4326
    ddl = str(CreateTable(BusStop.__table__).compile(dialect=pg_dialect))
    assert "geometry(POINT,4326)" in ddl or "GEOMETRY(POINT, 4326)" in ddl


def test_real_geoalchemy2_postgresql_after_create_when_installed():
    """
    When geoalchemy2 (0.15.2 in CI/Railway) is installed, execute GeoAlchemy2's real
    PostgreSQL DDL admin listener against a table containing GeoPoint and native Geometry.
    """
    geoalchemy2 = pytest.importorskip("geoalchemy2")
    from geoalchemy2.admin.dialects import postgresql as ga2_pg

    pg_dialect = postgresql.dialect()
    mock_bind = MagicMock()
    mock_bind.dialect = pg_dialect

    meta = MetaData()
    tbl = Table(
        "bus_stops_test_ddl",
        meta,
        Column("id", String, primary_key=True),
        Column("geom", GeoPoint(), nullable=False),
    )

    # Must not raise AttributeError: 'Text' object has no attribute 'spatial_index'
    ga2_pg.before_create(tbl, mock_bind)
    ga2_pg.after_create(tbl, mock_bind)

    # Also verify migration 0001 constructs native GeoAlchemy2 Geometry cleanly without unsupported kwargs
    native_geom = geoalchemy2.Geometry(geometry_type="POINT", srid=4326, spatial_index=False)
    assert native_geom.geometry_type == "POINT"
    assert native_geom.srid == 4326
    assert native_geom.spatial_index is False


def test_migration_0001_uses_native_geometry_and_preserves_gist_index(monkeypatch):
    mig = _load_initial_migration_module()
    source_text = pathlib.Path(mig.__file__).read_text(encoding="utf-8")

    # Ensure unsupported `management=` kwarg is not passed to Geometry()
    assert "management=" not in source_text
    # Ensure explicit PostGIS GiST index on bus_stops(geom) is preserved
    assert "CREATE INDEX IF NOT EXISTS idx_bus_stops_geom ON bus_stops USING GIST (geom)" in source_text

    # On SQLite, _geom_point_column_type() returns GeoPoint()
    monkeypatch.setattr(mig, "_is_postgresql", lambda: False)
    assert isinstance(mig._geom_point_column_type(), GeoPoint)

    # On PostgreSQL with geoalchemy2 installed, _geom_point_column_type() returns Geometry(POINT, 4326, spatial_index=False)
    monkeypatch.setattr(mig, "_is_postgresql", lambda: True)
    import sys, types

    fake_ga2 = types.SimpleNamespace(Geometry=_StrictGeoAlchemy0152Geometry)
    monkeypatch.setitem(sys.modules, "geoalchemy2", fake_ga2)
    pg_col_type = mig._geom_point_column_type()
    assert isinstance(pg_col_type, _StrictGeoAlchemy0152Geometry)
    assert pg_col_type.geometry_type == "POINT"
    assert pg_col_type.srid == 4326
    assert pg_col_type.spatial_index is False


def test_geopoint_sqlite_and_postgresql_srid_4326_binding():
    gp = GeoPoint()
    pg_dialect = postgresql.dialect()
    sq_dialect = sqlite.dialect()

    # Plain WKT string preserves SRID 4326 on PostgreSQL and raw WKT on SQLite
    assert gp.process_bind_param("POINT(3.3889 6.4531)", pg_dialect) == "SRID=4326;POINT(3.3889 6.4531)"
    assert gp.process_bind_param("SRID=4326;POINT(3.3889 6.4531)", pg_dialect) == "SRID=4326;POINT(3.3889 6.4531)"
    assert gp.process_bind_param("POINT(3.3889 6.4531)", sq_dialect) == "POINT(3.3889 6.4531)"

    # WKTElement-like object keeps SRID 4326 on PostgreSQL and strips cleanly to WKT on SQLite
    class _FakeWKT:
        def __init__(self, desc, srid):
            self.desc = desc
            self.srid = srid

    fake_el = _FakeWKT("POINT(3.3711 6.5095)", 4326)
    assert gp.process_bind_param(fake_el, sq_dialect) == "POINT(3.3711 6.5095)"
    if not base_mod.GEOALCHEMY2_AVAILABLE:
        assert gp.process_bind_param(fake_el, pg_dialect) == "SRID=4326;POINT(3.3711 6.5095)"

    # End-to-end SQLite table creation and round-trip insert/query
    eng = create_engine("sqlite:///:memory:")
    meta = MetaData()
    tbl = Table(
        "stops_sqlite_test",
        meta,
        Column("id", String, primary_key=True),
        Column("geom", GeoPoint(), nullable=False),
    )
    meta.create_all(eng)
    with eng.begin() as conn:
        conn.execute(tbl.insert().values(id="s1", geom=make_wkt_point(3.3889, 6.4531)))
        val = conn.execute(tbl.select().where(tbl.c.id == "s1")).fetchone()
        assert val is not None and val.geom == "POINT(3.3889 6.4531)"
    eng.dispose()

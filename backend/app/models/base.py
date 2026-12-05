import uuid
from sqlalchemy import Column, String, DateTime, Text, func
from sqlalchemy.orm import as_declarative, declared_attr
from sqlalchemy.types import TypeDecorator, UserDefinedType

try:
    from geoalchemy2 import Geometry as _GeoAlchemyGeometry
    from geoalchemy2.elements import WKTElement as _WKTElement

    GEOALCHEMY2_AVAILABLE = True
except ImportError:
    _GeoAlchemyGeometry = None
    _WKTElement = None
    GEOALCHEMY2_AVAILABLE = False


def make_wkt_point(lng: float, lat: float):
    """Build a PostGIS WKTElement when GeoAlchemy2 is installed, else a WKT string."""
    wkt = f"POINT({lng} {lat})"
    if GEOALCHEMY2_AVAILABLE and _WKTElement is not None:
        return _WKTElement(wkt, srid=4326)
    return wkt


class _PostgresGeometryPoint(UserDefinedType):
    cache_ok = True

    def get_col_spec(self, **kw):
        return "GEOMETRY(POINT, 4326)"


class GeoPoint(TypeDecorator):
    """
    Dialect-aware geospatial POINT(SRID 4326) column type.
    - On PostgreSQL: maps to PostGIS GEOMETRY(POINT, 4326) via GeoAlchemy2 (spatial_index=False so
      the migration's explicit GiST index remains authoritative) or raw PostGIS DDL fallback.
    - On SQLite / test environments without PostGIS: stores canonical WKT text 'POINT(lng lat)'.
    """

    impl = Text
    cache_ok = True

    # Expose GeoAlchemy2 0.15.x spatial attributes directly on the TypeDecorator so
    # geoalchemy2.admin.dialects.postgresql DDL event listeners (before_create/after_create/
    # before_drop/after_drop) never delegate attribute access through TypeDecorator to Text().
    geometry_type = "POINT"
    srid = 4326
    dimension = 2
    spatial_index = False
    use_N_D_index = False
    use_typmod = True
    from_text = "ST_GeomFromEWKT"
    name = "geometry"
    nullable = False
    _spatial_index_reflected = None

    def load_dialect_impl(self, dialect):
        if dialect.name == "postgresql":
            if GEOALCHEMY2_AVAILABLE and _GeoAlchemyGeometry is not None:
                return dialect.type_descriptor(
                    _GeoAlchemyGeometry(
                        geometry_type="POINT",
                        srid=4326,
                        spatial_index=False,
                    )
                )
            return dialect.type_descriptor(_PostgresGeometryPoint())
        return dialect.type_descriptor(Text())

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if dialect.name == "postgresql":
            if isinstance(value, str):
                return value if value.upper().startswith("SRID=") else f"SRID=4326;{value}"
            if GEOALCHEMY2_AVAILABLE and _WKTElement is not None:
                if hasattr(value, "desc") and getattr(value, "srid", -1) in (-1, 0, None):
                    return _WKTElement(str(value.desc), srid=4326)
                return value
            if hasattr(value, "desc"):
                desc = str(value.desc)
                return desc if desc.upper().startswith("SRID=") else f"SRID=4326;{desc}"
            raw = str(value)
            return raw if raw.upper().startswith("SRID=") else f"SRID=4326;{raw}"
        if hasattr(value, "desc"):
            return str(value.desc)
        return str(value)

    def process_result_value(self, value, dialect):
        return value


@as_declarative()
class Base:
    __allow_unmapped__ = True

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    created_at = Column(DateTime(timezone=True), server_default=func.now())
    updated_at = Column(DateTime(timezone=True), onupdate=func.now())

    @declared_attr
    def __tablename__(cls) -> str:
        return cls.__name__.lower()

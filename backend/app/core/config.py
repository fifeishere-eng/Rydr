from pathlib import Path
from typing import List, Optional
from pydantic_settings import BaseSettings, SettingsConfigDict


_BACKEND_DIR = Path(__file__).resolve().parents[2]


def normalize_database_url(url: Optional[str]) -> Optional[str]:
    """Normalize PostgreSQL URLs for SQLAlchemy 2.x + psycopg2 compatibility (including Neon)."""
    if not url:
        return None
    cleaned = url.strip()
    if not cleaned:
        return None
    if cleaned.startswith("postgres://"):
        return "postgresql://" + cleaned[len("postgres://") :]
    return cleaned


class Settings(BaseSettings):
    PROJECT_NAME: str = "Rydr"
    VERSION: str = "1.0.0"
    API_V1_STR: str = "/api/v1"
    ENVIRONMENT: str = "development"
    LOG_LEVEL: str = "INFO"

    # CORS: comma-separated list of allowed browser origins for staging/production
    # Example: https://rydr-admin.up.railway.app,https://admin.rydr.ng
    CORS_ORIGINS: str = ""

    # Location Settings
    # Only snap GPS directly onto a bus stop when standing right at the station/stop (<= 150m).
    # Farther GPS fixes remain custom coordinates so FirstLastMileResolver evaluates all nearby
    # boarding stops and preserves the passenger's real first-mile walking distance.
    MAX_SNAP_DISTANCE_METERS: float = 150.0

    # Routing Walking Policy (tunable starting defaults — override per environment/deployment)
    # Distinguishes direct walking, first-mile access, interchange transfer (per transfer walk),
    # last-mile egress, and cumulative total walking across the entire journey.
    ROUTING_MAX_DIRECT_WALK_METERS: float = 1000.0
    ROUTING_DIRECT_WALK_PREFER_TRANSIT_METERS: float = 650.0
    ROUTING_COMFORTABLE_ACCESS_WALK_METERS: float = 900.0
    ROUTING_MAX_ACCESS_WALK_METERS: float = 1800.0
    ROUTING_COMFORTABLE_TRANSFER_WALK_METERS: float = 400.0
    ROUTING_MAX_TRANSFER_WALK_METERS: float = 1100.0  # per individual transfer walk leg
    ROUTING_COMFORTABLE_EGRESS_WALK_METERS: float = 900.0
    ROUTING_MAX_EGRESS_WALK_METERS: float = 1800.0
    ROUTING_MAX_TOTAL_WALK_METERS: float = 2200.0  # cumulative across all walking in a journey

    # Auth & Security Settings
    # Expected Firebase project identifier (e.g. rydr-2f9b9) for token audience validation
    FIREBASE_PROJECT_ID: Optional[str] = None
    # FIREBASE_SERVICE_ACCOUNT accepts an inline JSON string (recommended for Railway secret variables)
    # or a filesystem path to a service-account JSON file.
    # Standard GOOGLE_APPLICATION_CREDENTIALS is also supported automatically.
    FIREBASE_SERVICE_ACCOUNT: Optional[str] = None
    ALLOW_DEV_AUTH_HEADER: bool = False  # Only enable explicitly for local non-Firebase development
    # Server-side API key required on /api/v1/admin/* via X-Rydr-Admin-Key (fails closed when unset/empty)
    RYDR_ADMIN_API_KEY: Optional[str] = None

    # Database Settings
    # DATABASE_URL: Runtime application URL (e.g. Neon pooled connection string)
    # DATABASE_DIRECT_URL: Direct PostgreSQL URL used by Alembic migrations (falls back to DATABASE_URL)
    DATABASE_URL: Optional[str] = None
    DATABASE_DIRECT_URL: Optional[str] = None

    # Legacy / Local Docker Compose PostgreSQL fallback settings
    POSTGRES_SERVER: str = "localhost"
    POSTGRES_USER: str = "busride_user"
    POSTGRES_PASSWORD: str = "busride_password"
    POSTGRES_DB: str = "busride_db"
    POSTGRES_PORT: str = "5432"

    @property
    def SQLALCHEMY_DATABASE_URI(self) -> str:
        normalized = normalize_database_url(self.DATABASE_URL)
        if normalized:
            return normalized
        return (
            f"postgresql://{self.POSTGRES_USER}:{self.POSTGRES_PASSWORD}"
            f"@{self.POSTGRES_SERVER}:{self.POSTGRES_PORT}/{self.POSTGRES_DB}"
        )

    @property
    def ALEMBIC_DATABASE_URI(self) -> str:
        direct = normalize_database_url(self.DATABASE_DIRECT_URL)
        if direct:
            return direct
        return self.SQLALCHEMY_DATABASE_URI

    # Redis (shared by FastAPI /ready check and Celery broker/result backend)
    REDIS_URL: str = "redis://localhost:6379/0"
    REQUIRE_REDIS_FOR_READY: Optional[bool] = None

    @property
    def require_redis_ready(self) -> bool:
        if self.REQUIRE_REDIS_FOR_READY is not None:
            return self.REQUIRE_REDIS_FOR_READY
        return self.ENVIRONMENT.lower() in ("staging", "production")

    @property
    def cors_origin_list(self) -> List[str]:
        origins = [o.strip().rstrip("/") for o in self.CORS_ORIGINS.split(",") if o.strip()]
        if origins:
            return origins
        if self.ENVIRONMENT.lower() == "development":
            return [
                "http://localhost:5173",
                "http://localhost:3000",
                "http://localhost:8081",
                "http://127.0.0.1:5173",
                "http://127.0.0.1:8081",
            ]
        return []

    # Graph artifact storage directory (set to /data/rydr_graphs when mounted on a Railway volume)
    GRAPH_ARTIFACT_DIR: str = "/tmp/rydr_graphs"

    @property
    def graph_artifact_dir(self) -> str:
        cleaned = (self.GRAPH_ARTIFACT_DIR or "").strip()
        return cleaned or "/tmp/rydr_graphs"

    # External Provider Configuration (optional, disabled until credentials supplied)
    GOOGLE_MAPS_API_KEY: Optional[str] = None
    # Primary pedestrian walking routing & one-time offline/admin road-geometry enrichment
    # Uses official HeiGIT host (https://api.heigit.org/openrouteservice; bare https://api.heigit.org also accepted)
    OPENROUTESERVICE_API_KEY: Optional[str] = None
    OPENROUTESERVICE_BASE_URL: str = "https://api.heigit.org/openrouteservice"
    # OpenRouteService Standard plan guardrails (Standard quota: 40 req/min, 2,000 req/day)
    ORS_TIMEOUT_SECONDS: float = 8.0
    ORS_MAX_REQUESTS_PER_MINUTE: int = 35
    ORS_MAX_REQUESTS_PER_DAY: int = 1900
    ORS_MAX_WALKING_DISTANCE_METERS: int = 25000
    ORS_RATE_LIMIT_COOLDOWN_SECONDS: int = 60

    # In-app Pedestrian Walking Directions Provider
    # "auto": OpenRouteService (HeiGIT) primary when OPENROUTESERVICE_API_KEY is set, with
    # automatic fallback to FOSSGIS OSRM Foot (strict 1 req/s rate-limited + TTL-cached).
    # Set "ors" for ORS-only, "osrm" for OSRM-only, or "disabled" to turn off remote walking paths.
    WALKING_ROUTING_PROVIDER: str = "auto"  # auto | ors | osrm | disabled
    OSRM_FOOT_BASE_URL: str = "https://routing.openstreetmap.de/routed-foot"
    WALKING_ROUTING_CACHE_TTL_SECONDS: int = 600

    # Server-side Universal Address Search & Geocoding Provider
    # Supported values: "photon" (default, free open-source OSM autocomplete), "ors" (Pelias via OpenRouteService), "nominatim", "disabled"
    GEOCODING_PROVIDER: str = "photon"
    # Swap to a self-hosted Photon instance URL for high-volume commercial production
    PHOTON_BASE_URL: str = "https://photon.komoot.io"
    NOMINATIM_BASE_URL: str = "https://nominatim.openstreetmap.org"
    GEOCODING_TIMEOUT_SECONDS: float = 7.5
    GEOCODING_CACHE_TTL_SECONDS: int = 600
    GEOCODING_MAX_REQUESTS_PER_MINUTE: int = 45
    GEOCODING_USER_AGENT: str = "Rydr-Lagos-Transit/1.0 (+https://rydr.ng)"

    model_config = SettingsConfigDict(
        env_file=(str(_BACKEND_DIR / ".env"), ".env"),
        extra="ignore",
    )


settings = Settings()

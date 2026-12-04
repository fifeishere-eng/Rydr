from pydantic_settings import BaseSettings
from typing import Optional


class Settings(BaseSettings):
    PROJECT_NAME: str = "Rydr"
    VERSION: str = "1.0.0"
    API_V1_STR: str = "/api/v1"
    ENVIRONMENT: str = "development"

    # Location Settings
    MAX_SNAP_DISTANCE_METERS: float = 1000.0  # 1 km by default

    # Auth & Security Settings
    FIREBASE_SERVICE_ACCOUNT: Optional[str] = None
    ALLOW_DEV_AUTH_HEADER: bool = False  # Only enable explicitly for local non-Firebase development

    # Database Settings
    DATABASE_URL: Optional[str] = None
    POSTGRES_SERVER: str = "localhost"
    POSTGRES_USER: str = "busride_user"
    POSTGRES_PASSWORD: str = "busride_password"
    POSTGRES_DB: str = "busride_db"
    POSTGRES_PORT: str = "5432"

    @property
    def SQLALCHEMY_DATABASE_URI(self) -> str:
        if self.DATABASE_URL:
            return self.DATABASE_URL
        return (
            f"postgresql://{self.POSTGRES_USER}:{self.POSTGRES_PASSWORD}"
            f"@{self.POSTGRES_SERVER}:{self.POSTGRES_PORT}/{self.POSTGRES_DB}"
        )

    # Redis
    REDIS_URL: str = "redis://localhost:6379/0"

    # Graph artifact storage directory
    GRAPH_ARTIFACT_DIR: str = "/tmp/rydr_graphs"

    # External Provider Configuration (optional, disabled until credentials supplied)
    GOOGLE_MAPS_API_KEY: Optional[str] = None

    class Config:
        env_file = ".env"
        extra = "ignore"


settings = Settings()

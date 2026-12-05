from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from .config import settings
from app.models.base import Base


def _build_engine(database_uri: str):
    if database_uri.startswith("sqlite"):
        return create_engine(
            database_uri,
            pool_pre_ping=True,
            connect_args={"check_same_thread": False},
        )
    # Hosted PostgreSQL / Neon pooled connection safe defaults:
    # - pool_pre_ping verifies connections after Neon serverless scale-to-zero / PgBouncer idle drops
    # - pool_recycle refreshes TLS/pooled sockets proactively
    # - psycopg2 avoids server-side prepared statement conflicts with PgBouncer transaction pooling
    return create_engine(
        database_uri,
        pool_pre_ping=True,
        pool_recycle=300,
        pool_size=5,
        max_overflow=10,
        pool_timeout=30,
    )


engine = _build_engine(settings.SQLALCHEMY_DATABASE_URI)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

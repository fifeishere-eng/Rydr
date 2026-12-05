import os
import tempfile
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

# Ensure settings/engine never attempt to connect to an unreachable or hosted Postgres during test imports
_TEST_DB_FILE = os.path.join(tempfile.gettempdir(), f"rydr_pytest_{os.getpid()}.db")
os.environ["DATABASE_URL"] = f"sqlite:///{_TEST_DB_FILE}"
os.environ["DATABASE_DIRECT_URL"] = f"sqlite:///{_TEST_DB_FILE}"

from app.main import app
from app.models import Base
from app.core.database import get_db
from app.core.security import get_current_user
from app.services.routing.graph_provider import get_graph_provider


@pytest.fixture(scope="function")
def db_session():
    engine = create_engine(
        f"sqlite:///{_TEST_DB_FILE}",
        connect_args={"check_same_thread": False},
    )
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()
        engine.dispose()


@pytest.fixture(scope="function")
def client(db_session):
    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    def override_get_current_user():
        return {"uid": "test-firebase-uid", "email": "test@rydr.ng", "roles": ["administrator", "passenger"]}

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = override_get_current_user
    get_graph_provider().clear()

    with TestClient(app) as test_client:
        yield test_client

    app.dependency_overrides.clear()
    get_graph_provider().clear()

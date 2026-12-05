import os
import sqlite3
import tempfile
from alembic.config import Config
from alembic import command


def test_alembic_upgrade_and_downgrade_cycle():
    db_file = os.path.join(tempfile.gettempdir(), f"rydr_alembic_test_{os.getpid()}.db")
    if os.path.exists(db_file):
        os.remove(db_file)

    prev_db_url = os.environ.get("DATABASE_URL")
    prev_direct_url = os.environ.get("DATABASE_DIRECT_URL")
    sqlite_uri = f"sqlite:///{db_file}"
    os.environ["DATABASE_URL"] = sqlite_uri
    os.environ["DATABASE_DIRECT_URL"] = sqlite_uri
    try:
        backend_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
        cfg = Config(os.path.join(backend_root, "alembic.ini"))
        cfg.set_main_option("script_location", os.path.join(backend_root, "alembic"))

        # Update settings in-place so env.py strictly targets the temporary SQLite test DB
        from app.core.config import settings
        orig_uri = settings.DATABASE_URL
        orig_direct_uri = settings.DATABASE_DIRECT_URL
        settings.DATABASE_URL = sqlite_uri
        settings.DATABASE_DIRECT_URL = sqlite_uri
        assert settings.ALEMBIC_DATABASE_URI == sqlite_uri
        try:
            command.upgrade(cfg, "head")
            conn = sqlite3.connect(db_file)
            tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            conn.close()
            assert "users" in tables
            assert "bus_stops" in tables
            assert "edges" in tables
            assert "graph_snapshots" in tables
            assert "telemetry_records" in tables
            assert "operational_incidents" in tables

            command.downgrade(cfg, "base")
            conn = sqlite3.connect(db_file)
            tables_after = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            conn.close()
            assert "bus_stops" not in tables_after
            assert "edges" not in tables_after

            command.upgrade(cfg, "head")
        finally:
            settings.DATABASE_URL = orig_uri
            settings.DATABASE_DIRECT_URL = orig_direct_uri
    finally:
        if prev_db_url is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = prev_db_url
        if prev_direct_url is None:
            os.environ.pop("DATABASE_DIRECT_URL", None)
        else:
            os.environ["DATABASE_DIRECT_URL"] = prev_direct_url
        if os.path.exists(db_file):
            os.remove(db_file)

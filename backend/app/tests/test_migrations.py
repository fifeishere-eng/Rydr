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
    os.environ["DATABASE_URL"] = f"sqlite:///{db_file}"
    try:
        backend_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
        cfg = Config(os.path.join(backend_root, "alembic.ini"))
        cfg.set_main_option("script_location", os.path.join(backend_root, "alembic"))

        # Update settings in-place so env.py reads test SQLite URI
        from app.core.config import settings
        orig_uri = settings.DATABASE_URL
        settings.DATABASE_URL = f"sqlite:///{db_file}"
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
    finally:
        if prev_db_url is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = prev_db_url
        if os.path.exists(db_file):
            os.remove(db_file)

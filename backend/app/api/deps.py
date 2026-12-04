from typing import Generator
from app.core.database import SessionLocal
from fastapi import Depends

def get_db() -> Generator:
    try:
        db = SessionLocal()
        yield db
    finally:
        db.close()

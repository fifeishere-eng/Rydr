from pydantic import BaseModel
from typing import Optional, Dict, Any
from datetime import datetime

class GraphSnapshotSchema(BaseModel):
    id: str
    created_at: datetime
    status: str
    checksum: Optional[str] = None
    source_transit_dataset: Optional[str] = None
    graph_statistics: Optional[Dict[str, Any]] = None
    serialized_artifact_path: Optional[str] = None

    class Config:
        from_attributes = True

class GraphSnapshotCreate(BaseModel):
    id: str
    status: str = 'Draft'
    checksum: Optional[str] = None
    source_transit_dataset: Optional[str] = None
    graph_statistics: Optional[Dict[str, Any]] = None
    serialized_artifact_path: Optional[str] = None

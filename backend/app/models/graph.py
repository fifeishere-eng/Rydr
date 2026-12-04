from sqlalchemy import Column, String, JSON
from .base import Base


class GraphSnapshot(Base):
    __tablename__ = "graph_snapshots"

    status = Column(String, default="Draft", nullable=False, index=True)  # Draft, Active, Archived
    checksum = Column(String, nullable=True)
    topology_version = Column(String, nullable=True)
    temporal_version = Column(String, nullable=True)
    source_transit_dataset = Column(String, nullable=True)
    graph_statistics = Column(JSON, nullable=True)
    serialized_artifact_path = Column(String, nullable=True)

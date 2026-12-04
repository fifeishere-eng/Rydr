import os
import logging
import networkx as nx
from sqlalchemy.orm import Session
from app.models.graph import GraphSnapshot

logger = logging.getLogger(__name__)


class TransitGraphProvider:
    _instance = None

    def __new__(cls, *args, **kwargs):
        if not cls._instance:
            cls._instance = super(TransitGraphProvider, cls).__new__(cls)
            cls._instance._graph = None
            cls._instance._active_version = None
        return cls._instance

    def get_graph(self) -> nx.DiGraph:
        if self._graph is None:
            raise ValueError("Graph not loaded. Admin must activate a snapshot.")
        return self._graph

    def has_graph(self) -> bool:
        return self._graph is not None and self._graph.number_of_nodes() > 0

    def get_active_version(self) -> str:
        return self._active_version or "unloaded"

    def set_graph(self, graph: nx.DiGraph, version: str = "in-memory") -> None:
        """Public method to install an already-constructed NetworkX DiGraph (used by runtime activation & tests)."""
        self._graph = graph
        self._active_version = version

    def clear(self) -> None:
        self._graph = None
        self._active_version = None

    def load_active_graph(self, db: Session) -> bool:
        """Loads the currently active snapshot from DB if present on disk."""
        active_snapshot = (
            db.query(GraphSnapshot)
            .filter(GraphSnapshot.status == "Active")
            .order_by(GraphSnapshot.created_at.desc())
            .first()
        )
        if not active_snapshot:
            logger.warning("No active graph snapshot found in database.")
            return False

        self.load_snapshot(active_snapshot)
        return True

    def load_snapshot(self, snapshot: GraphSnapshot) -> None:
        """Hot swaps the active graph from a serialized GraphML snapshot."""
        logger.info("Loading graph snapshot: %s", snapshot.id)
        if not snapshot.serialized_artifact_path or not os.path.exists(snapshot.serialized_artifact_path):
            raise FileNotFoundError(f"Graph snapshot artifact missing: {snapshot.serialized_artifact_path}")

        new_graph = nx.read_graphml(snapshot.serialized_artifact_path)
        self._graph = new_graph
        self._active_version = snapshot.id
        logger.info("Graph hot reload successful (%d nodes, %d edges).", new_graph.number_of_nodes(), new_graph.number_of_edges())


def get_graph_provider() -> TransitGraphProvider:
    return TransitGraphProvider()

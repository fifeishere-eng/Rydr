export interface GraphSnapshot {
  id: string;
  createdAt: string;
  status: 'Draft' | 'Active' | 'Archived';
  topologyVersion: string | null;
  temporalVersion: string | null;
  sourceTransitDataset?: string | null;
  graphStatistics: {
    nodes?: number;
    edges?: number;
    node_count?: number;
    edge_count?: number;
    routes?: number;
    [key: string]: any;
  } | null;
}

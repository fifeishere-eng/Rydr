import type { GraphSnapshot } from '../models/GraphSnapshot';
import { adminApi, type DataMode } from '@/api/adminApi';
import { CommandOperation, type OperationContext } from '@/core/CommandFramework';
import { AdminEventBus, AdminEventType } from '@/core/AdminEventBus';

const DEMO_SNAPSHOTS: GraphSnapshot[] = [
  {
    id: 'demo_snap_active',
    createdAt: new Date().toISOString(),
    status: 'Active',
    topologyVersion: 'topo_demo_v1',
    temporalVersion: 'temp_demo_v1',
    graphStatistics: { nodes: 24, edges: 64, routes: 12 },
  },
];

export class BuildGraphCommand extends CommandOperation<{ sourceName: string }, any> {
  protected async validate(input: { sourceName: string }): Promise<void> {
    if (!input.sourceName || !input.sourceName.trim()) {
      throw new Error('Source dataset name is required to compile a routing graph.');
    }
  }

  protected async execute(input: { sourceName: string }): Promise<any> {
    return adminApi.buildGraph(input.sourceName.trim());
  }

  protected async audit(input: { sourceName: string }, result: any, context: OperationContext): Promise<void> {
    console.info(`[Audit][${context.userId}] Built graph snapshot ${result?.snapshot_id} from ${input.sourceName}`);
  }
}

export class ActivateSnapshotCommand extends CommandOperation<{ snapshotId: string }, any> {
  protected async validate(input: { snapshotId: string }): Promise<void> {
    if (!input.snapshotId) {
      throw new Error('Snapshot ID is required for activation.');
    }
  }

  protected async execute(input: { snapshotId: string }): Promise<any> {
    return adminApi.activateSnapshot(input.snapshotId);
  }

  protected async audit(input: { snapshotId: string }, result: any, context: OperationContext): Promise<void> {
    console.info(`[Audit][${context.userId}] Activated graph snapshot ${input.snapshotId}`);
    AdminEventBus.getInstance().publish(AdminEventType.GRAPH_VERSION_ACTIVATED, {
      snapshotId: input.snapshotId,
      result,
    });
  }
}

class GraphRepository {
  async getSnapshots(): Promise<{ snapshots: GraphSnapshot[]; mode: DataMode }> {
    try {
      const res = await adminApi.getGraphSnapshots();
      return { snapshots: res.data || [], mode: 'live_backend' };
    } catch {
      return { snapshots: DEMO_SNAPSHOTS, mode: 'demo_preview' };
    }
  }

  async getHealth(): Promise<{ health: any; mode: DataMode }> {
    try {
      const res = await adminApi.getGraphHealth();
      return { health: res, mode: 'live_backend' };
    } catch {
      return {
        health: { status: 'offline', reason: 'Backend API unreachable' },
        mode: 'demo_preview',
      };
    }
  }
}

export const graphRepository = new GraphRepository();

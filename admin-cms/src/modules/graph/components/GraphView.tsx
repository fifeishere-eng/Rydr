import React, { useEffect, useState } from 'react';
import {
  graphRepository,
  BuildGraphCommand,
  ActivateSnapshotCommand,
} from '../repository/GraphRepository';
import type { GraphSnapshot } from '../models/GraphSnapshot';
import { adminApi, type DataMode } from '@/api/adminApi';
import { useAuthStore, canPerformWriteAction } from '@/core/authStore';
import { Network, Activity, Clock, Box, PlusCircle, Play, Database } from 'lucide-react';

export const GraphView: React.FC = () => {
  const { userId, role } = useAuthStore();
  const canWrite = canPerformWriteAction(role);

  const [snapshots, setSnapshots] = useState<GraphSnapshot[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [mode, setMode] = useState<DataMode>('live_backend');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const fetchAll = async () => {
    setLoading(true);
    const [snapRes, healthRes] = await Promise.all([
      graphRepository.getSnapshots(),
      graphRepository.getHealth(),
    ]);
    setSnapshots(snapRes.snapshots);
    setHealth(healthRes.health);
    setMode(snapRes.mode);
    setLoading(false);
  };

  useEffect(() => {
    fetchAll();
  }, []);

  const handleBuildSnapshot = async () => {
    if (!canWrite) return;
    setBusy(true);
    setMessage(null);
    try {
      const cmd = new BuildGraphCommand();
      const res = await cmd.executePipeline(
        { sourceName: 'rydr_curated_lagos_v1' },
        { userId, timestamp: new Date().toISOString() }
      );
      setMessage({ kind: 'ok', text: `Compiled draft snapshot ${res.snapshot_id}. Validate and activate below.` });
      await fetchAll();
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Build failed: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };

  const handleActivate = async (snapshotId: string) => {
    if (!canWrite) return;
    setBusy(true);
    setMessage(null);
    try {
      const cmd = new ActivateSnapshotCommand();
      const res = await cmd.executePipeline(
        { snapshotId },
        { userId, timestamp: new Date().toISOString() }
      );
      setMessage({ kind: 'ok', text: res.message || `Activated snapshot ${snapshotId}.` });
      await fetchAll();
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Activation rejected: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };

  const handleSeedLagos = async () => {
    if (!canWrite) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await adminApi.seedLagosBaseline();
      setMessage({
        kind: 'ok',
        text: `Imported Lagos baseline (${res.import_report?.records_imported ?? 0} records) and activated ${res.activated_snapshot_id}.`,
      });
      await fetchAll();
    } catch (e: any) {
      setMessage({ kind: 'err', text: `Seed failed: ${e.message}` });
    } finally {
      setBusy(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Active':
        return 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30';
      case 'Draft':
        return 'bg-sky-500/15 text-sky-400 border border-sky-500/30';
      default:
        return 'bg-zinc-500/15 text-zinc-400 border border-zinc-500/30';
    }
  };

  const activeSnap = snapshots.find((s) => s.status === 'Active');

  return (
    <div className="p-8 max-w-[1500px] mx-auto space-y-6">
      <div className="flex flex-wrap justify-between items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Rydr Network Graph Digital Twin</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Compile, validate, and hot-reload Lagos transit routing snapshots via the CommandFramework.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${mode === 'live_backend' ? 'text-emerald-400 bg-emerald-500/10 border-emerald-500/20' : 'text-amber-400 bg-amber-500/10 border-amber-500/20'}`}>
            {mode === 'live_backend' ? 'Live Graph Engine' : 'Demo Preview (API Offline)'}
          </span>
          <button
            disabled={!canWrite || busy}
            onClick={handleSeedLagos}
            className="flex items-center gap-2 bg-white/5 hover:bg-white/10 border border-white/15 text-white px-3.5 py-2 rounded-lg text-sm font-medium disabled:opacity-40"
          >
            <Database className="h-4 w-4 text-emerald-400" />
            Seed Curated Lagos
          </button>
          <button
            disabled={!canWrite || busy}
            onClick={handleBuildSnapshot}
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
          >
            <PlusCircle className="h-4 w-4" />
            Build Draft Snapshot
          </button>
        </div>
      </div>

      {message && (
        <div
          className={`glass-panel px-4 py-3 rounded-xl text-sm border ${
            message.kind === 'ok'
              ? 'border-emerald-500/30 text-emerald-300'
              : 'border-rose-500/30 text-rose-300'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <div className="glass-panel rounded-xl p-5">
          <div className="flex items-center justify-between pb-2">
            <h3 className="text-xs font-semibold uppercase text-zinc-400">Active Nodes</h3>
            <Network className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="text-2xl font-bold text-white">
            {activeSnap?.graphStatistics?.nodes ?? activeSnap?.graphStatistics?.node_count ?? 0}
          </div>
          <p className="text-xs text-zinc-500 mt-1">Lagos bus stops & hubs</p>
        </div>
        <div className="glass-panel rounded-xl p-5">
          <div className="flex items-center justify-between pb-2">
            <h3 className="text-xs font-semibold uppercase text-zinc-400">Active Edges</h3>
            <Activity className="h-4 w-4 text-sky-400" />
          </div>
          <div className="text-2xl font-bold text-white">
            {activeSnap?.graphStatistics?.edges ?? activeSnap?.graphStatistics?.edge_count ?? 0}
          </div>
          <p className="text-xs text-zinc-500 mt-1">Directed transit segments</p>
        </div>
        <div className="glass-panel rounded-xl p-5">
          <div className="flex items-center justify-between pb-2">
            <h3 className="text-xs font-semibold uppercase text-zinc-400">Topology Version</h3>
            <Box className="h-4 w-4 text-amber-400" />
          </div>
          <div className="text-lg font-mono font-bold text-white truncate">
            {activeSnap?.topologyVersion || 'None'}
          </div>
          <p className="text-xs text-zinc-500 mt-1">Graph Health: {health?.status || 'unknown'}</p>
        </div>
        <div className="glass-panel rounded-xl p-5">
          <div className="flex items-center justify-between pb-2">
            <h3 className="text-xs font-semibold uppercase text-zinc-400">Temporal Version</h3>
            <Clock className="h-4 w-4 text-violet-400" />
          </div>
          <div className="text-lg font-mono font-bold text-white truncate">
            {activeSnap?.temporalVersion || 'None'}
          </div>
          <p className="text-xs text-zinc-500 mt-1">Calendars & headways hash</p>
        </div>
      </div>

      <div className="glass-panel rounded-xl p-6">
        <h3 className="text-lg font-semibold text-white">Snapshot Version History</h3>
        <p className="text-xs text-zinc-400 mb-4 mt-0.5">
          Only snapshots passing GraphQualityAssessor (non-empty, non-negative weights) may be activated.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-white/10 text-xs uppercase text-zinc-400">
              <tr>
                <th className="py-3 px-4">Snapshot ID</th>
                <th className="py-3 px-4">Topology</th>
                <th className="py-3 px-4">Temporal</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Nodes / Edges</th>
                <th className="py-3 px-4">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-zinc-400">Loading snapshots...</td>
                </tr>
              ) : snapshots.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-zinc-400">
                    No graph snapshots compiled yet. Click "Seed Curated Lagos" or "Build Draft Snapshot".
                  </td>
                </tr>
              ) : (
                snapshots.map((snap) => (
                  <tr key={snap.id} className="hover:bg-white/[0.02]">
                    <td className="py-3.5 px-4 font-mono text-white font-medium">{snap.id}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-zinc-300">{snap.topologyVersion || 'N/A'}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-zinc-300">{snap.temporalVersion || 'N/A'}</td>
                    <td className="py-3.5 px-4">
                      <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${getStatusColor(snap.status)}`}>
                        {snap.status}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-zinc-200">
                      {snap.graphStatistics?.nodes ?? snap.graphStatistics?.node_count ?? 0} /{' '}
                      {snap.graphStatistics?.edges ?? snap.graphStatistics?.edge_count ?? 0}
                    </td>
                    <td className="py-3.5 px-4">
                      {snap.status !== 'Active' ? (
                        <button
                          disabled={!canWrite || busy || mode === 'demo_preview'}
                          onClick={() => handleActivate(snap.id)}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-md bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-600/30 disabled:opacity-40"
                        >
                          <Play className="w-3 h-3" /> Activate
                        </button>
                      ) : (
                        <span className="text-xs text-emerald-400 font-semibold">Live</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

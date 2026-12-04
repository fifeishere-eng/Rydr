import { useEffect, useState } from "react";
import { Save, Database, Shield } from "lucide-react";
import { adminApi, type DataMode } from "@/api/adminApi";
import { Role, useAuthStore, canModifySettingsOrUsers } from "@/core/authStore";

interface SettingRow {
  key: string;
  value: any;
  category: string;
  description: string;
  updated_by: string;
}

const FALLBACK_SETTINGS: SettingRow[] = [
  { key: "max_snap_distance_meters", value: 1000, category: "routing", description: "Maximum distance (m) to snap GPS coordinates to a transit stop.", updated_by: "system_default" },
  { key: "route_expiry_minutes", value: 15, category: "routing", description: "Minutes before generated route options expire.", updated_by: "system_default" },
  { key: "fare_staleness_days", value: 90, category: "data_quality", description: "Days before unverified fares are flagged as outdated.", updated_by: "system_default" },
  { key: "telemetry_raw_gps_stripping", value: true, category: "privacy", description: "Strip raw GPS coordinates on server-side telemetry ingestion.", updated_by: "system_default" },
  { key: "default_operating_city", value: "Lagos", category: "operations", description: "Default city scope for operations dashboard and network graph.", updated_by: "system_default" },
];

export function SettingsView() {
  const { role, setRole, userId } = useAuthStore();
  const canEdit = canModifySettingsOrUsers(role);

  const [settings, setSettings] = useState<SettingRow[]>([]);
  const [mode, setMode] = useState<DataMode>("live_backend");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  const loadSettings = async () => {
    try {
      const res = await adminApi.getSettings();
      setSettings(res.data || []);
      setMode("live_backend");
    } catch {
      setSettings(FALLBACK_SETTINGS);
      setMode("demo_preview");
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSaveSetting = async (row: SettingRow) => {
    if (!canEdit) return;
    setStatusMessage(null);
    if (mode === "demo_preview") {
      setStatusMessage(`Saved '${row.key}' locally (backend API offline).`);
      return;
    }
    try {
      await adminApi.updateSetting(row.key, {
        value: row.value,
        category: row.category,
        description: row.description,
        updated_by: userId,
      });
      setStatusMessage(`Persisted '${row.key}' to Rydr backend.`);
      await loadSettings();
    } catch (e: any) {
      setStatusMessage(`Failed to save '${row.key}': ${e.message}`);
    }
  };

  const handleSeedLagos = async () => {
    if (!canEdit) return;
    setSeeding(true);
    setStatusMessage(null);
    try {
      const res = await adminApi.seedLagosBaseline();
      setStatusMessage(
        `Seeded curated Lagos baseline (${res.import_report?.records_imported ?? 0} records) and activated snapshot ${res.activated_snapshot_id}.`
      );
    } catch (e: any) {
      setStatusMessage(`Seed failed: ${e.message}`);
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="p-8 max-w-[1100px] mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Rydr Operational Settings</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Configure routing parameters, data quality thresholds, privacy enforcement, and operator RBAC role.
          </p>
        </div>
        <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${mode === "live_backend" ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" : "text-amber-400 bg-amber-500/10 border-amber-500/20"}`}>
          {mode === "live_backend" ? "Live Backend Config" : "Local Preview Config"}
        </span>
      </div>

      {statusMessage && (
        <div className="glass-panel px-4 py-3 rounded-xl border border-emerald-500/30 text-emerald-300 text-sm">
          {statusMessage}
        </div>
      )}

      {/* Active Operator Role Switcher (RBAC Testing) */}
      <div className="glass-panel p-6 rounded-xl space-y-3">
        <div className="flex items-center gap-2 text-white font-semibold">
          <Shield className="w-4 h-4 text-emerald-400" />
          Active Operator Role (RBAC)
        </div>
        <p className="text-xs text-zinc-400">
          Controls write access across Users, Graph Activation, Schedules, Incidents, and Settings.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          {Object.values(Role).map((r) => (
            <button
              key={r}
              onClick={() => setRole(r)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold border transition-colors ${
                role === r
                  ? "bg-emerald-600 border-emerald-500 text-white"
                  : "bg-white/5 border-white/10 text-zinc-300 hover:bg-white/10"
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {/* Operational Configuration Controls */}
      <div className="glass-panel rounded-xl divide-y divide-white/10">
        {settings.map((row) => (
          <div key={row.key} className="p-5 flex flex-wrap items-center justify-between gap-4">
            <div className="flex-1 min-w-[260px]">
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-semibold text-white">{row.key}</span>
                <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-white/5 text-zinc-400">
                  {row.category}
                </span>
              </div>
              <p className="text-xs text-zinc-400 mt-1">{row.description}</p>
            </div>

            <div className="flex items-center gap-3">
              {typeof row.value === "boolean" ? (
                <button
                  disabled={!canEdit}
                  onClick={() => {
                    const updated = { ...row, value: !row.value };
                    setSettings((prev) => prev.map((s) => (s.key === row.key ? updated : s)));
                    handleSaveSetting(updated);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${
                    row.value
                      ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                      : "bg-zinc-800 border-white/10 text-zinc-400"
                  } disabled:opacity-40`}
                >
                  {row.value ? "ENABLED" : "DISABLED"}
                </button>
              ) : (
                <>
                  <input
                    disabled={!canEdit}
                    value={String(row.value)}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const parsed = typeof row.value === "number" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
                      setSettings((prev) => prev.map((s) => (s.key === row.key ? { ...s, value: parsed } : s)));
                    }}
                    className="w-36 bg-zinc-900 border border-white/10 rounded-lg px-3 py-1.5 text-sm text-white disabled:opacity-50"
                  />
                  <button
                    disabled={!canEdit}
                    onClick={() => handleSaveSetting(row)}
                    className="inline-flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg text-xs font-semibold disabled:opacity-40"
                  >
                    <Save className="w-3.5 h-3.5" /> Save
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Lagos Baseline Seeding Tool */}
      <div className="glass-panel p-6 rounded-xl flex flex-wrap items-center justify-between gap-4">
        <div>
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Database className="w-4 h-4 text-emerald-400" />
            Curated Lagos Corridor Baseline
          </h3>
          <p className="text-xs text-zinc-400 mt-1">
            Ingests the 24-hub Lagos curated baseline (explicitly labelled as estimated provenance) and compiles + activates a routing snapshot.
          </p>
        </div>
        <button
          disabled={!canEdit || seeding}
          onClick={handleSeedLagos}
          className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
        >
          {seeding ? "Seeding & Building..." : "Seed Lagos Baseline & Activate Graph"}
        </button>
      </div>
    </div>
  );
}

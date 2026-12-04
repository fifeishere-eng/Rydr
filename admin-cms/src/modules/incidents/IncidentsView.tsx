import { useEffect, useState } from "react";
import { AlertTriangle, Clock, Search, MapPin, CheckCircle } from "lucide-react";
import { MOCK_TRANSIT_ENV } from "../../lib/mock-data";
import { adminApi, type DataMode } from "@/api/adminApi";
import { AdminEventBus, AdminEventType } from "@/core/AdminEventBus";
import { useAuthStore, canPerformWriteAction } from "@/core/authStore";

export function IncidentsView() {
  const { role, userId } = useAuthStore();
  const canWrite = canPerformWriteAction(role);

  const [incidents, setIncidents] = useState<any[]>([]);
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<DataMode>("live_backend");
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState("High");
  const [description, setDescription] = useState("");
  const [routeIdsText, setRouteIdsText] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadIncidents = async () => {
    try {
      const res = await adminApi.getIncidents();
      setIncidents(res.data || []);
      setMode("live_backend");
    } catch {
      setIncidents(MOCK_TRANSIT_ENV.incidents);
      setMode("demo_preview");
    }
  };

  useEffect(() => {
    loadIncidents();
  }, []);

  const handleReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !title.trim()) return;
    setFeedback(null);
    const affectedRoutes = routeIdsText
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (mode === "demo_preview") {
      const localInc = {
        id: `INC-LOCAL-${Date.now()}`,
        code: `INC-${Math.floor(1000 + Math.random() * 9000)}`,
        title: title.trim(),
        severity,
        status: "Active",
        routeIds: affectedRoutes,
        description: description.trim(),
      };
      setIncidents((prev) => [localInc, ...prev]);
      AdminEventBus.getInstance().publish(AdminEventType.INCIDENT_CREATED, localInc);
      setShowForm(false);
      setTitle("");
      setDescription("");
      setRouteIdsText("");
      setFeedback("Incident added locally (connect Rydr backend to persist).");
      return;
    }

    try {
      const res = await adminApi.createIncident({
        title: title.trim(),
        severity,
        description: description.trim(),
        affected_route_ids: affectedRoutes,
        reported_by: userId,
      });
      AdminEventBus.getInstance().publish(AdminEventType.INCIDENT_CREATED, res.data);
      setShowForm(false);
      setTitle("");
      setDescription("");
      setRouteIdsText("");
      setFeedback(`Created incident ${res.data?.code}.`);
      await loadIncidents();
    } catch (err: any) {
      setFeedback(`Failed to create incident: ${err.message}`);
    }
  };

  const handleResolve = async (incId: string) => {
    if (!canWrite) return;
    if (mode === "demo_preview") {
      setIncidents((prev) => prev.map((i) => (i.id === incId ? { ...i, status: "Resolved" } : i)));
      return;
    }
    try {
      await adminApi.updateIncident(incId, { status: "Resolved" });
      await loadIncidents();
    } catch (err: any) {
      setFeedback(`Resolve failed: ${err.message}`);
    }
  };

  const filtered = incidents.filter((inc) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      (inc.title || "").toLowerCase().includes(q) ||
      (inc.code || inc.id || "").toLowerCase().includes(q) ||
      (inc.status || "").toLowerCase().includes(q)
    );
  });

  return (
    <div className="p-8 max-w-[1200px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Incidents Management</h1>
          <p className="text-sm text-zinc-400 mt-1">Report and resolve Lagos transit disruptions, traffic delays, and terminal advisories.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${mode === "live_backend" ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" : "text-amber-400 bg-amber-500/10 border-amber-500/20"}`}>
            {mode === "live_backend" ? "Live Incidents API" : "Demonstration Data"}
          </span>
          <button
            disabled={!canWrite}
            onClick={() => setShowForm((s) => !s)}
            className="flex items-center gap-2 bg-rose-600 hover:bg-rose-500 text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
          >
            <AlertTriangle className="w-4 h-4" />
            Report Incident
          </button>
        </div>
      </div>

      {feedback && (
        <div className="glass-panel px-4 py-3 rounded-xl border border-emerald-500/25 text-emerald-300 text-sm">
          {feedback}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleReport} className="glass-panel p-5 rounded-xl space-y-4">
          <h3 className="text-sm font-semibold text-white">Report Service Disruption</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Incident title (e.g., Flooded lane at Ketu)"
              className="md:col-span-2 bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
              required
            />
            <select
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
              className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
            >
              <option value="Low">Low</option>
              <option value="Medium">Medium</option>
              <option value="High">High</option>
              <option value="Critical">Critical</option>
            </select>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <input
              value={routeIdsText}
              onChange={(e) => setRouteIdsText(e.target.value)}
              placeholder="Affected route IDs (comma-separated)"
              className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
            />
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Operational note / expected delay"
              className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowForm(false)} className="px-3 py-1.5 text-sm text-zinc-400">
              Cancel
            </button>
            <button type="submit" className="bg-rose-600 hover:bg-rose-500 text-white px-4 py-1.5 rounded-lg text-sm font-semibold">
              Publish Incident
            </button>
          </div>
        </form>
      )}

      <div className="glass-panel p-4 rounded-xl flex gap-3 border border-white/10 items-center">
        <Search className="w-4 h-4 text-zinc-400 ml-1" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search incidents by ID, title, or status..."
          className="bg-transparent border-none text-white focus:outline-none flex-1 text-sm placeholder:text-zinc-500"
        />
      </div>

      <div className="space-y-3">
        {filtered.length === 0 ? (
          <div className="glass-panel p-10 text-center text-zinc-400 rounded-xl">No incidents matching your search.</div>
        ) : (
          filtered.map((inc) => (
            <div key={inc.id} className="glass-panel p-5 rounded-xl flex flex-wrap items-center justify-between gap-4 border border-white/10">
              <div className="flex items-start gap-4">
                <div
                  className={`p-3 rounded-lg border ${
                    inc.severity === "Critical"
                      ? "bg-rose-500/10 border-rose-500/20 text-rose-400"
                      : inc.severity === "High"
                        ? "bg-amber-500/10 border-amber-500/20 text-amber-400"
                        : "bg-sky-500/10 border-sky-500/20 text-sky-400"
                  }`}
                >
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-semibold text-white">{inc.title}</h3>
                    <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-xs font-mono text-zinc-400">
                      {inc.code || inc.id}
                    </span>
                  </div>
                  {inc.description && <p className="text-xs text-zinc-400 mt-1">{inc.description}</p>}
                  <div className="mt-2 flex items-center gap-4 text-xs text-zinc-400">
                    <span className="flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5" /> Routes: {(inc.routeIds || []).join(", ") || "All / Unassigned"}
                    </span>
                    <span className="flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" /> Severity: {inc.severity}
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={`px-2.5 py-1 text-xs font-semibold uppercase tracking-wider rounded-md border ${
                    inc.status === "Active"
                      ? "text-rose-400 bg-rose-500/10 border-rose-500/20"
                      : inc.status === "Resolved"
                        ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                        : "text-sky-400 bg-sky-500/10 border-sky-500/20"
                  }`}
                >
                  {inc.status}
                </span>
                {inc.status !== "Resolved" && canWrite && (
                  <button
                    onClick={() => handleResolve(inc.id)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-md bg-emerald-600/20 border border-emerald-500/30 text-emerald-300 hover:bg-emerald-600/30"
                  >
                    <CheckCircle className="w-3.5 h-3.5" /> Resolve
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

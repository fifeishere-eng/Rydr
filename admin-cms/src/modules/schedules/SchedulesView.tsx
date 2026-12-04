import { useEffect, useState } from "react";
import { Calendar as CalendarIcon, Clock, GitBranch, Plus } from "lucide-react";
import { adminApi, type DataMode } from "@/api/adminApi";
import { useAuthStore, canPerformWriteAction } from "@/core/authStore";

const DEMO_CALENDARS = [
  { id: "demo-1", code: "daily", name: "Standard Daily Service", description: "Monday – Sunday Lagos core operating hours", status: "active" },
  { id: "demo-2", code: "weekday", name: "Standard Weekdays", description: "Monday – Friday commuter peak schedule", status: "active" },
  { id: "demo-3", code: "weekend", name: "Standard Weekends", description: "Saturday – Sunday reduced-headway service", status: "active" },
];

export function SchedulesView() {
  const { role } = useAuthStore();
  const canWrite = canPerformWriteAction(role);

  const [activeTab, setActiveTab] = useState<"calendars" | "frequencies">("calendars");
  const [calendars, setCalendars] = useState<any[]>([]);
  const [routes, setRoutes] = useState<any[]>([]);
  const [mode, setMode] = useState<DataMode>("live_backend");
  const [showCreate, setShowCreate] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = async () => {
    try {
      const [cRes, fRes] = await Promise.all([adminApi.getCalendars(), adminApi.getFrequencies()]);
      setCalendars(cRes.data || []);
      setRoutes(fRes.data?.routes || []);
      setMode("live_backend");
    } catch {
      setCalendars(DEMO_CALENDARS);
      setRoutes([]);
      setMode("demo_preview");
    }
  };

  useEffect(() => {
    loadData();
  }, []);

  const handleCreateCalendar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite || !newCode.trim() || !newName.trim()) return;
    setFeedback(null);
    if (mode === "demo_preview") {
      setCalendars((prev) => [
        { id: `local-${Date.now()}`, code: newCode.trim(), name: newName.trim(), description: newDesc.trim(), status: "draft" },
        ...prev,
      ]);
      setShowCreate(false);
      setNewCode("");
      setNewName("");
      setNewDesc("");
      setFeedback("Added in demo preview mode (connect backend to persist).");
      return;
    }
    try {
      await adminApi.createCalendar({
        code: newCode.trim(),
        name: newName.trim(),
        description: newDesc.trim(),
      });
      setShowCreate(false);
      setNewCode("");
      setNewName("");
      setNewDesc("");
      setFeedback("Service calendar saved to Rydr backend.");
      await loadData();
    } catch (err: any) {
      setFeedback(`Error creating calendar: ${err.message}`);
    }
  };

  const handleUpdateHeadway = async (routeId: string, headway: number) => {
    if (!canWrite || mode !== "live_backend") return;
    try {
      await adminApi.createFrequency({
        route_id: routeId,
        start_time: "05:30",
        end_time: "22:00",
        headway_minutes: headway,
        is_peak: headway <= 10,
      });
      setFeedback("Updated route frequency in backend.");
      await loadData();
    } catch (err: any) {
      setFeedback(`Failed to update headway: ${err.message}`);
    }
  };

  return (
    <div className="p-8 max-w-[1200px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Schedules & Service Calendars</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Manage Lagos service calendars, operating hours, and route headways used by the temporal routing engine.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${mode === "live_backend" ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" : "text-amber-400 bg-amber-500/10 border-amber-500/20"}`}>
            {mode === "live_backend" ? "Live Backend" : "Demo Preview"}
          </span>
          <button
            disabled={!canWrite}
            onClick={() => setShowCreate((s) => !s)}
            className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-2 rounded-lg text-sm font-semibold disabled:opacity-40"
          >
            <Plus className="w-4 h-4" />
            Create Calendar
          </button>
        </div>
      </div>

      {feedback && (
        <div className="glass-panel px-4 py-3 rounded-xl border border-emerald-500/25 text-emerald-300 text-sm">
          {feedback}
        </div>
      )}

      {showCreate && (
        <form onSubmit={handleCreateCalendar} className="glass-panel p-5 rounded-xl space-y-4">
          <h3 className="text-sm font-semibold text-white">New Service Calendar</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <input
              value={newCode}
              onChange={(e) => setNewCode(e.target.value)}
              placeholder="Code (e.g., holiday-2026)"
              className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
              required
            />
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Name (e.g., Public Holidays)"
              className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
              required
            />
            <input
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Description"
              className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-2 text-sm text-white"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowCreate(false)} className="px-3 py-1.5 text-sm text-zinc-400">
              Cancel
            </button>
            <button type="submit" className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-1.5 rounded-lg text-sm font-semibold">
              Save Calendar
            </button>
          </div>
        </form>
      )}

      <div className="flex gap-4 border-b border-white/10">
        <button
          onClick={() => setActiveTab("calendars")}
          className={`pb-3 px-2 text-sm font-medium border-b-2 transition-colors ${activeTab === "calendars" ? "border-emerald-500 text-emerald-400" : "border-transparent text-zinc-400 hover:text-white"}`}
        >
          Service Calendars ({calendars.length})
        </button>
        <button
          onClick={() => setActiveTab("frequencies")}
          className={`pb-3 px-2 text-sm font-medium border-b-2 transition-colors ${activeTab === "frequencies" ? "border-emerald-500 text-emerald-400" : "border-transparent text-zinc-400 hover:text-white"}`}
        >
          Route Operating Hours & Headways ({routes.length})
        </button>
      </div>

      {activeTab === "calendars" && (
        <div className="space-y-3">
          {calendars.map((cal) => (
            <div key={cal.id} className="glass-panel p-5 rounded-xl flex items-center justify-between border border-white/10">
              <div className="flex items-start gap-4">
                <div className="p-3 bg-white/5 rounded-lg border border-white/10">
                  <CalendarIcon className="w-5 h-5 text-emerald-400" />
                </div>
                <div>
                  <h3 className="text-base font-semibold text-white">{cal.name}</h3>
                  <p className="text-sm text-zinc-400 mt-0.5">{cal.description || "Lagos transit service calendar"}</p>
                  <span className="inline-flex items-center gap-1 mt-2 px-2 py-0.5 rounded bg-white/5 border border-white/10 text-xs font-mono text-zinc-300">
                    <GitBranch className="w-3 h-3" /> {cal.code}
                  </span>
                </div>
              </div>
              <span className="px-2.5 py-1 text-xs font-semibold uppercase rounded-md border text-emerald-400 bg-emerald-500/10 border-emerald-500/20">
                {cal.status}
              </span>
            </div>
          ))}
        </div>
      )}

      {activeTab === "frequencies" && (
        <div className="space-y-3">
          {routes.length === 0 ? (
            <div className="glass-panel p-8 text-center rounded-xl">
              <Clock className="w-8 h-8 text-zinc-500 mx-auto mb-3" />
              <h3 className="text-white font-medium">No Live Routes Loaded</h3>
              <p className="text-zinc-400 text-sm mt-1">
                Seed the curated Lagos baseline or import a GTFS feed from Network Graph to configure route headways.
              </p>
            </div>
          ) : (
            routes.map((rt) => (
              <div key={rt.id} className="glass-panel p-4 rounded-xl flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-semibold text-white">{rt.name}</div>
                  <div className="text-xs text-zinc-400 mt-0.5">
                    {rt.transport_type?.toUpperCase()} · {rt.operating_hours_start || "05:30"} – {rt.operating_hours_end || "22:00"}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-xs text-zinc-400">Headway:</span>
                  {[5, 10, 15, 20].map((mins) => (
                    <button
                      key={mins}
                      disabled={!canWrite}
                      onClick={() => handleUpdateHeadway(rt.id, mins)}
                      className={`px-2.5 py-1 rounded text-xs font-mono border ${
                        rt.frequency_minutes === mins
                          ? "bg-emerald-600 border-emerald-500 text-white"
                          : "bg-white/5 border-white/10 text-zinc-300 hover:bg-white/10"
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from "react";
import { ShieldAlert, CheckCircle2, Database, RefreshCw, AlertTriangle } from "lucide-react";
import { adminApi, type DataMode } from "@/api/adminApi";

export function DataQualityView() {
  const [quality, setQuality] = useState<any>(null);
  const [sources, setSources] = useState<any[]>([]);
  const [jobs, setJobs] = useState<any[]>([]);
  const [mode, setMode] = useState<DataMode>("live_backend");
  const [loading, setLoading] = useState(true);

  const loadAll = async () => {
    setLoading(true);
    try {
      const [qRes, sRes, jRes] = await Promise.all([
        adminApi.getDataQuality(),
        adminApi.getDataSources(),
        adminApi.getIngestionJobs(),
      ]);
      setQuality(qRes.data);
      setSources(sRes.data || []);
      setJobs(jRes.data || []);
      setMode("live_backend");
    } catch {
      setMode("demo_preview");
      setQuality({
        totals: { stops: 24, routes: 12, edges: 64, fares: 12, data_sources: 7 },
        issues: {
          missing_coordinates_count: 0,
          duplicate_stops_count: 0,
          isolated_stops_count: 0,
          routes_missing_edges_count: 0,
          unverified_stops_count: 24,
          unverified_fares_count: 12,
          outdated_fares_count: 0,
          recent_failed_imports: 0,
          recent_import_conflicts: 0,
        },
        coverage_by_area: [
          { area: "Eti-Osa", stop_count: 3 },
          { area: "Ikeja", stop_count: 3 },
          { area: "Kosofe", stop_count: 3 },
          { area: "Lagos Island", stop_count: 2 },
          { area: "Lagos Mainland", stop_count: 2 },
          { area: "Surulere", stop_count: 2 },
          { area: "Alimosho", stop_count: 2 },
          { area: "Amuwo-Odofin", stop_count: 2 },
          { area: "Ikorodu", stop_count: 2 },
        ],
      });
      setSources([
        { code: "rydr_curated_lagos_v1", name: "Rydr Curated Lagos Corridor Baseline", source_type: "curated", license: "Internal", coverage_area: "Lagos State (24 Major Hubs)", status: "active" },
        { code: "osm_lagos_transit", name: "OpenStreetMap Lagos Public Transport", source_type: "osm", license: "ODbL 1.0", coverage_area: "Lagos BRT lanes & partial stops", status: "ready_adapter_offline" },
        { code: "lagos_ferries_gtfs", name: "Lagos Water Transport Open GTFS", source_type: "gtfs", license: "CC BY 4.0", coverage_area: "Lagos Waterways", status: "ready_for_feed_upload" },
        { code: "lamata_brt_gtfs", name: "LAMATA Official GTFS", source_type: "gtfs", license: "Agency Agreement Required", coverage_area: "Regulated BRT & Bus", status: "pending_credentials" },
        { code: "shuttlers_partner_api", name: "Shuttlers Partner API", source_type: "api", license: "Partner Agreement Required", coverage_area: "Scheduled Bus Pooling", status: "pending_credentials" },
        { code: "faster_ng_partner", name: "Faster.ng Transit Data", source_type: "api", license: "Commercial Agreement Required", coverage_area: "Lagos & Nigerian Cities", status: "pending_credentials" },
      ]);
      setJobs([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const issues = quality?.issues || {};

  return (
    <div className="p-8 max-w-[1500px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Transit Data Quality & Provenance</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Monitor missing coordinates, duplicate or isolated stops, unverified fares, import health, and Lagos LGA coverage.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${mode === "live_backend" ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" : "text-amber-400 bg-amber-500/10 border-amber-500/20"}`}>
            {mode === "live_backend" ? "Live Database Audit" : "Offline Baseline Preview"}
          </span>
          <button
            onClick={loadAll}
            className="flex items-center gap-2 bg-white/5 hover:bg-white/10 border border-white/10 text-white px-3 py-2 rounded-lg text-sm"
          >
            <RefreshCw className="w-4 h-4" /> Re-Audit
          </button>
        </div>
      </div>

      {loading ? (
        <div className="glass-panel p-12 text-center text-zinc-400 rounded-xl">Running data quality checks...</div>
      ) : (
        <>
          {/* Issue Counters */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            {[
              { label: "Missing Coordinates", value: issues.missing_coordinates_count ?? 0, badIfPositive: true },
              { label: "Duplicate Stops", value: issues.duplicate_stops_count ?? 0, badIfPositive: true },
              { label: "Isolated Stops", value: issues.isolated_stops_count ?? 0, badIfPositive: true },
              { label: "Routes Missing Edges", value: issues.routes_missing_edges_count ?? 0, badIfPositive: true },
              { label: "Unverified Stops", value: issues.unverified_stops_count ?? 0, badIfPositive: false },
              { label: "Estimated/Unverified Fares", value: issues.unverified_fares_count ?? 0, badIfPositive: false },
              { label: "Outdated Fares (>90d)", value: issues.outdated_fares_count ?? 0, badIfPositive: true },
              { label: "Import Conflicts", value: issues.recent_import_conflicts ?? 0, badIfPositive: false },
            ].map((item) => {
              const isAlert = item.badIfPositive && item.value > 0;
              return (
                <div key={item.label} className="glass-panel p-5 rounded-xl flex items-center justify-between">
                  <div>
                    <div className="text-xs text-zinc-400 font-medium">{item.label}</div>
                    <div className="text-2xl font-bold text-white mt-1">{item.value}</div>
                  </div>
                  {isAlert ? (
                    <ShieldAlert className="w-5 h-5 text-rose-400" />
                  ) : item.value > 0 ? (
                    <AlertTriangle className="w-5 h-5 text-amber-400" />
                  ) : (
                    <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  )}
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Data Sources Registry */}
            <div className="lg:col-span-2 glass-panel rounded-xl p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-white flex items-center gap-2">
                  <Database className="w-4 h-4 text-emerald-400" /> Data Source Health & Licensing
                </h2>
                <span className="text-xs text-zinc-400">{sources.length} configured providers</span>
              </div>
              <div className="divide-y divide-white/10">
                {sources.map((src) => (
                  <div key={src.code} className="py-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-white">{src.name}</div>
                      <div className="text-xs text-zinc-400 mt-0.5">
                        {src.coverage_area} · License: {src.license || "Unspecified"}
                      </div>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-md text-xs font-mono border ${
                        src.status === "active"
                          ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/25"
                          : src.status === "pending_credentials"
                            ? "text-amber-400 bg-amber-500/10 border-amber-500/25"
                            : "text-blue-400 bg-blue-500/10 border-blue-500/25"
                      }`}
                    >
                      {src.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Lagos LGA Coverage Breakdown */}
            <div className="glass-panel rounded-xl p-6 space-y-4">
              <h2 className="text-lg font-semibold text-white">Lagos Coverage by Area</h2>
              <p className="text-xs text-zinc-400">
                Verified visibility into active stops per administrative area. Areas not listed have no imported stops yet.
              </p>
              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                {(quality?.coverage_by_area || []).length === 0 ? (
                  <div className="text-sm text-zinc-500 py-6 text-center">No stops imported yet.</div>
                ) : (
                  (quality?.coverage_by_area || []).map((row: any) => (
                    <div key={row.area} className="flex items-center justify-between text-sm py-1.5 border-b border-white/5">
                      <span className="text-zinc-200">{row.area}</span>
                      <span className="font-mono text-emerald-400 font-semibold">{row.stop_count} stops</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Recent Ingestion Jobs */}
          <div className="glass-panel rounded-xl p-6 space-y-3">
            <h2 className="text-lg font-semibold text-white">Recent Ingestion Jobs</h2>
            {jobs.length === 0 ? (
              <p className="text-sm text-zinc-400">No ingestion jobs recorded yet. Use Settings or Network Graph to import a dataset.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="text-xs uppercase text-zinc-400 border-b border-white/10">
                    <tr>
                      <th className="py-2 pr-4">Source</th>
                      <th className="py-2 pr-4">Method</th>
                      <th className="py-2 pr-4">Status</th>
                      <th className="py-2 pr-4">Imported / Skipped</th>
                      <th className="py-2 pr-4">Conflicts</th>
                      <th className="py-2">Quality</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {jobs.map((j) => (
                      <tr key={j.id}>
                        <td className="py-2.5 pr-4 font-medium text-white">{j.source_name}</td>
                        <td className="py-2.5 pr-4 font-mono text-xs text-zinc-300">{j.import_method}</td>
                        <td className="py-2.5 pr-4 text-xs text-emerald-400">{j.status}</td>
                        <td className="py-2.5 pr-4 text-zinc-300">{j.records_imported} / {j.records_skipped}</td>
                        <td className="py-2.5 pr-4 text-amber-400">{j.conflicts_detected}</td>
                        <td className="py-2.5 font-mono text-white">{j.quality_score}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

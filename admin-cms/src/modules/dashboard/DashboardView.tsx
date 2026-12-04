import { useEffect, useState } from "react";
import { SystemHealth } from "./components/SystemHealth";
import { GlobalTimeline } from "./components/GlobalTimeline";
import { OperationsMap, type TopologyData } from "../operations/components/OperationsMap";
import { Users, AlertCircle, MapPin, Network } from "lucide-react";
import { MOCK_TRANSIT_ENV } from "../../lib/mock-data";
import { adminApi, type DataMode } from "@/api/adminApi";

export function DashboardView() {
  const [overview, setOverview] = useState<any>(null);
  const [topology, setTopology] = useState<TopologyData | null>(null);
  const [mode, setMode] = useState<DataMode>("live_backend");

  useEffect(() => {
    Promise.all([adminApi.getOverview(), adminApi.getMapTopology()])
      .then(([ovRes, topoRes]) => {
        setOverview(ovRes.data);
        setTopology(topoRes.data);
        setMode("live_backend");
      })
      .catch(() => {
        setOverview(null);
        setTopology(null);
        setMode("demo_preview");
      });
  }, []);

  const stats =
    mode === "live_backend" && overview
      ? [
          { label: "Active Stops", value: overview.active_stops, sub: `${overview.active_routes} routes`, icon: MapPin, color: "text-emerald-400" },
          { label: "Graph Edges", value: overview.active_edges, sub: overview.active_snapshot?.id || "No snapshot", icon: Network, color: "text-sky-400" },
          { label: "Active Incidents", value: overview.active_incidents, sub: "Lagos live", icon: AlertCircle, color: "text-amber-400" },
          { label: "Registered Users", value: overview.total_users, sub: `${overview.active_journeys} active trips`, icon: Users, color: "text-violet-400" },
        ]
      : [
          { label: "Demo Vehicles", value: MOCK_TRANSIT_ENV.systemHealth.activeVehicles, sub: "Preview", icon: Network, color: "text-sky-400" },
          { label: "Demo OTP Score", value: `${MOCK_TRANSIT_ENV.systemHealth.onTimePerformance}%`, sub: "Preview", icon: MapPin, color: "text-emerald-400" },
          { label: "Demo Incidents", value: MOCK_TRANSIT_ENV.systemHealth.activeIncidents, sub: "Preview", icon: AlertCircle, color: "text-amber-400" },
          { label: "Demo Riders Today", value: MOCK_TRANSIT_ENV.systemHealth.totalRidersToday.toLocaleString(), sub: "Preview", icon: Users, color: "text-violet-400" },
        ];

  return (
    <div className="p-8 max-w-[1600px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Rydr Live Operations Center</h1>
          <p className="text-sm text-zinc-400 mt-1">Lagos transit graph health, active operations, and service telemetry.</p>
        </div>
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5">
            <span className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-75 ${mode === "live_backend" ? "bg-emerald-400" : "bg-amber-400"}`}></span>
            <span className={`relative inline-flex rounded-full h-2.5 w-2.5 ${mode === "live_backend" ? "bg-emerald-500" : "bg-amber-500"}`}></span>
          </span>
          <span className={`text-xs font-semibold ${mode === "live_backend" ? "text-emerald-400" : "text-amber-400"}`}>
            {mode === "live_backend" ? "Connected to Rydr API" : "Demonstration Preview (API Offline)"}
          </span>
        </div>
      </div>

      {/* KPI Widgets */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {stats.map((stat) => (
          <div
            key={stat.label}
            className="glass-panel p-6 rounded-xl flex items-center justify-between transition-all duration-200 hover:bg-white/[0.06] hover:border-white/20"
          >
            <div>
              <p className="text-sm font-medium text-zinc-400">{stat.label}</p>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-bold text-white tracking-tight">{stat.value}</span>
                <span className="text-xs font-medium text-zinc-400">{stat.sub}</span>
              </div>
            </div>
            <div className={`p-3 rounded-full bg-white/5 border border-white/10 ${stat.color}`}>
              <stat.icon className="w-5 h-5" />
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 pt-2">
        <div className="lg:col-span-2 flex flex-col h-[600px] space-y-6">
          <SystemHealth />
          <div className="flex-1 relative rounded-xl overflow-hidden border border-white/10 shadow-lg">
            <OperationsMap topology={topology} />
            <div className="absolute top-4 left-4 z-10 glass-panel px-3 py-1.5 rounded-md">
              <span className="text-xs font-medium text-white flex items-center">
                <span className={`w-2 h-2 rounded-full mr-2 ${mode === "live_backend" ? "bg-emerald-500" : "bg-amber-500"}`}></span>
                {mode === "live_backend" ? "Lagos Live Network View" : "Lagos Preview Map"}
              </span>
            </div>
          </div>
        </div>
        <div className="lg:col-span-1">
          <GlobalTimeline />
        </div>
      </div>
    </div>
  );
}

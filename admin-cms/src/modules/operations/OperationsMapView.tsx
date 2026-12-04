import { useEffect, useState } from "react";
import { OperationsMap, type MapLayerVisibility, type TopologyData } from "./components/OperationsMap";
import { GitBranch, Network, AlertTriangle, MapPin } from "lucide-react";
import { adminApi, type DataMode } from "@/api/adminApi";

export function OperationsMapView() {
  const [layers, setLayers] = useState<MapLayerVisibility>({
    stops: true,
    routes: true,
    incidents: true,
    demoVehicles: false,
  });
  const [topology, setTopology] = useState<TopologyData | null>(null);
  const [mode, setMode] = useState<DataMode>("live_backend");

  useEffect(() => {
    adminApi
      .getMapTopology()
      .then((res) => {
        setTopology(res.data);
        setMode("live_backend");
      })
      .catch(() => {
        setTopology(null);
        setMode("demo_preview");
      });
  }, []);

  const toggleLayer = (key: keyof MapLayerVisibility) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="p-8 max-w-[1600px] mx-auto space-y-6 h-full flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-4 shrink-0">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Rydr Operations Map</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Interactive Lagos transit network topology with live MapLibre layer visibility controls.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <span className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${mode === "live_backend" ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/25" : "text-amber-400 bg-amber-500/10 border-amber-500/25"}`}>
            <GitBranch className="w-3.5 h-3.5 inline mr-1.5" />
            {mode === "live_backend" ? "Live Topology Feed" : "Demonstration Map Preview"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 shrink-0">
        {[
          { label: "Active Stops Mapped", value: topology ? String(topology.stops.length) : "6 (Demo)", icon: MapPin },
          { label: "Directed Route Edges", value: topology ? String(topology.edges.length) : "5 (Demo)", icon: Network },
          { label: "Geolocated Incidents", value: topology ? String(topology.incidents.length) : "1 (Demo)", icon: AlertTriangle },
        ].map((stat) => (
          <div key={stat.label} className="glass-panel p-4 rounded-xl flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-md bg-white/5 border border-white/10">
                <stat.icon className="w-4 h-4 text-emerald-400" />
              </div>
              <span className="text-sm font-medium text-zinc-300">{stat.label}</span>
            </div>
            <span className="text-xl font-bold text-white">{stat.value}</span>
          </div>
        ))}
      </div>

      <div className="flex-1 min-h-[500px] relative rounded-xl overflow-hidden border border-white/10 shadow-lg">
        <OperationsMap layers={layers} topology={topology} />

        {/* Live MapLibre Layer Controls */}
        <div className="absolute top-4 right-4 z-10 glass-panel p-4 rounded-xl w-64 flex flex-col gap-3">
          <h3 className="text-xs font-semibold text-white uppercase tracking-wider">Map Layers</h3>
          {(
            [
              { key: "routes", name: "Route Topology", color: "bg-emerald-500" },
              { key: "stops", name: "Transit Stops", color: "bg-sky-400" },
              { key: "incidents", name: "Active Incidents", color: "bg-amber-500" },
              { key: "demoVehicles", name: "Demo Vehicles (Sim)", color: "bg-teal-400" },
            ] as Array<{ key: keyof MapLayerVisibility; name: string; color: string }>
          ).map((layer) => {
            const active = layers[layer.key];
            return (
              <button
                key={layer.key}
                type="button"
                onClick={() => toggleLayer(layer.key)}
                className="flex items-center gap-3 text-left hover:opacity-90"
              >
                <div
                  className={`w-4 h-4 rounded border flex items-center justify-center ${
                    active ? "border-emerald-500 bg-emerald-500/20" : "border-zinc-600 bg-zinc-800"
                  }`}
                >
                  {active && <div className={`w-2 h-2 rounded-sm ${layer.color}`} />}
                </div>
                <span className={`text-sm ${active ? "text-white font-medium" : "text-zinc-500"}`}>
                  {layer.name}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

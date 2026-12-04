import { useState, useEffect } from "react";
import { AdminEventBus, AdminEventType } from "@/core/AdminEventBus";

interface SubSystemHealth {
  name: string;
  status: "healthy" | "warning" | "critical";
  message: string;
}

export function SystemHealth() {
  const [systems, setSystems] = useState<SubSystemHealth[]>([
    { name: "Transit Graph", status: "healthy", message: "v18 Active" },
    { name: "Temporal Engine", status: "healthy", message: "Normal" },
    { name: "Telemetry", status: "healthy", message: "Receiving" },
    { name: "Background Tracking", status: "healthy", message: "Normal" },
    { name: "Routing", status: "healthy", message: "24ms avg" },
    { name: "Notifications", status: "warning", message: "3 failures in 10m" },
    { name: "API", status: "healthy", message: "99.9% uptime" },
    { name: "Database", status: "healthy", message: "Replication OK" },
  ]);

  useEffect(() => {
    // In real app, listen to AdminEventBus for SYSTEM_HEALTH_UPDATED
    const unsubscribe = AdminEventBus.getInstance().subscribe(AdminEventType.SYSTEM_HEALTH_UPDATED, (newHealth) => {
      setSystems(newHealth);
    });
    return unsubscribe;
  }, []);

  const getStatusColor = (status: string) => {
    switch (status) {
      case "healthy": return "text-emerald-500 bg-emerald-500/10 border-emerald-500/20";
      case "warning": return "text-amber-500 bg-amber-500/10 border-amber-500/20";
      case "critical": return "text-rose-500 bg-rose-500/10 border-rose-500/20";
      default: return "text-zinc-500 bg-zinc-500/10 border-zinc-500/20";
    }
  };

  return (
    <div className="glass-panel rounded-xl p-6">
      <h2 className="text-lg font-semibold text-white mb-4 tracking-tight">System Health</h2>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {systems.map((sys) => (
          <div key={sys.name} className="flex flex-col p-4 rounded-lg bg-white/5 border border-white/5">
            <span className="text-sm font-medium text-zinc-400">{sys.name}</span>
            <div className="mt-2 flex items-center justify-between">
              <span className="text-xs font-medium text-white">{sys.message}</span>
              <span className={`px-2 py-1 text-[10px] font-semibold uppercase tracking-wider rounded-md border ${getStatusColor(sys.status)}`}>
                {sys.status}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

import { useState } from "react";
// import { AdminEventBus, AdminEventType } from "@/core/AdminEventBus";
import { Activity, AlertTriangle, Play, Settings2 } from "lucide-react";
import { MOCK_TRANSIT_ENV } from "../../../lib/mock-data";

interface TimelineEvent {
  id: string;
  time: string;
  type: "info" | "warning" | "success" | "critical";
  message: string;
  context?: string;
}

export function GlobalTimeline() {
  const [events] = useState<TimelineEvent[]>([
    { id: "1", time: "12:26", type: "warning", message: "Notification failure", context: "User 819a" },
    { id: "2", time: "12:19", type: "success", message: "Journey completed", context: "Trace 112x" },
    { id: "3", time: "12:06", type: "info", message: "Route rerouted", context: "Trace 112x" },
    { id: "4", time: "12:03", type: "critical", message: "Incident Created", context: MOCK_TRANSIT_ENV.incidents[0].title },
    { id: "5", time: "11:49", type: "warning", message: "GPS outage detected", context: "Device 90b" },
    { id: "6", time: "11:44", type: "info", message: "Schedule Published", context: "Holiday Timetable" },
    { id: "7", time: "11:41", type: "success", message: "Graph v18 Activated", context: "System" },
  ]);

  const getIcon = (type: string) => {
    switch (type) {
      case "critical": return <AlertTriangle className="w-4 h-4 text-rose-500" />;
      case "warning": return <AlertTriangle className="w-4 h-4 text-amber-500" />;
      case "success": return <Play className="w-4 h-4 text-emerald-500" />;
      default: return <Settings2 className="w-4 h-4 text-blue-500" />;
    }
  };

  return (
    <div className="glass-panel rounded-xl flex flex-col h-full max-h-[600px]">
      <div className="p-6 border-b border-white/5">
        <h2 className="text-lg font-semibold text-white tracking-tight flex items-center">
          <Activity className="w-5 h-5 mr-2 text-zinc-400" />
          Global Timeline
        </h2>
      </div>
      <div className="flex-1 p-6 overflow-y-auto space-y-6">
        {events.map((event, i) => (
          <div key={event.id} className="relative flex gap-4">
            {i !== events.length - 1 && (
              <div className="absolute left-4 top-8 bottom-[-24px] w-px bg-white/10" />
            )}
            <div className="relative flex-shrink-0 w-8 h-8 rounded-full bg-background border border-white/10 flex items-center justify-center z-10">
              {getIcon(event.type)}
            </div>
            <div className="flex-1 pt-1">
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-white">{event.message}</p>
                <span className="text-xs font-mono text-zinc-500">{event.time}</span>
              </div>
              {event.context && (
                <p className="text-xs text-zinc-400 mt-1">{event.context}</p>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

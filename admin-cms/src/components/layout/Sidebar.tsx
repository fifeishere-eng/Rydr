import { NavLink } from "react-router-dom";
import { cn } from "@/shared/utils/utils";
import {
  LayoutDashboard,
  Map,
  CalendarClock,
  Activity,
  AlertTriangle,
  Users,
  Settings,
  Network,
  ShieldCheck,
} from "lucide-react";
import { RydrLogo } from "../brand/RydrLogo";
import { useAuthStore } from "@/core/authStore";

const navigation = [
  { name: "Dashboard", href: "/", icon: LayoutDashboard },
  { name: "Operations Map", href: "/operations", icon: Map },
  { name: "Network Graph", href: "/graph", icon: Network },
  { name: "Data Quality", href: "/quality", icon: ShieldCheck },
  { name: "Schedules", href: "/schedules", icon: CalendarClock },
  { name: "Analytics", href: "/analytics", icon: Activity },
  { name: "Incidents", href: "/incidents", icon: AlertTriangle },
  { name: "Users", href: "/users", icon: Users },
  { name: "Settings", href: "/settings", icon: Settings },
];

export function Sidebar() {
  const { displayName, role } = useAuthStore();

  return (
    <aside className="flex h-full w-64 flex-col border-r border-white/10 bg-background/95 backdrop-blur">
      <div className="flex h-16 items-center px-5 border-b border-white/10">
        <RydrLogo />
      </div>
      <nav className="flex-1 space-y-1 px-3 py-4 overflow-y-auto" aria-label="Rydr CMS Navigation">
        {navigation.map((item) => (
          <NavLink
            key={item.name}
            to={item.href}
            end={item.href === "/"}
            className={({ isActive }) =>
              cn(
                "group flex items-center px-3 py-2.5 text-sm font-medium rounded-lg transition-colors",
                isActive
                  ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/25"
                  : "text-zinc-400 hover:bg-white/5 hover:text-white border border-transparent"
              )
            }
          >
            <item.icon className="mr-3 h-4 w-4 flex-shrink-0" aria-hidden="true" />
            {item.name}
          </NavLink>
        ))}
      </nav>
      <div className="p-4 border-t border-white/10">
        <div className="flex items-center">
          <div className="h-9 w-9 rounded-full bg-emerald-500/20 flex items-center justify-center border border-emerald-500/30">
            <span className="text-xs text-emerald-300 font-bold">
              {displayName.slice(0, 2).toUpperCase()}
            </span>
          </div>
          <div className="ml-3 min-w-0">
            <p className="text-sm font-semibold text-white truncate">{displayName}</p>
            <p className="text-[11px] font-mono text-emerald-400">{role}</p>
          </div>
        </div>
      </div>
    </aside>
  );
}

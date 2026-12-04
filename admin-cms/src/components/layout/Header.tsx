import { useState, useEffect } from "react";
import { Bell, Search, Database } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { adminApi } from "@/api/adminApi";

export function Header() {
  const [query, setQuery] = useState("");
  const [backendLive, setBackendLive] = useState<boolean | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    adminApi
      .getOverview()
      .then(() => setBackendLive(true))
      .catch(() => setBackendLive(false));
  }, []);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    const q = query.trim().toLowerCase();
    if (q.includes("inc")) navigate("/incidents");
    else if (q.includes("snap") || q.includes("graph")) navigate("/graph");
    else if (q.includes("user")) navigate("/users");
    else if (q.includes("qual") || q.includes("source")) navigate("/quality");
    else navigate("/operations");
  };

  return (
    <header className="flex h-16 shrink-0 items-center gap-x-4 border-b border-white/10 bg-background/95 backdrop-blur px-6 shadow-sm">
      <div className="flex flex-1 items-center gap-x-4">
        <form className="relative flex flex-1 max-w-xl" onSubmit={handleSubmit}>
          <label htmlFor="search-field" className="sr-only">
            Search Rydr Operations
          </label>
          <Search
            className="pointer-events-none absolute inset-y-0 left-0 h-full w-4 text-zinc-500"
            aria-hidden="true"
          />
          <input
            id="search-field"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="block w-full border-0 py-1.5 pl-7 pr-2 bg-transparent text-white focus:ring-0 sm:text-sm placeholder:text-zinc-500"
            placeholder="Jump to stops, snapshots, incidents, users, quality..."
            type="search"
          />
        </form>
        <div className="flex items-center gap-3 ml-auto">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
              backendLive === true
                ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/25"
                : backendLive === false
                  ? "bg-amber-500/10 text-amber-400 border-amber-500/25"
                  : "bg-white/5 text-zinc-400 border-white/10"
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            {backendLive === true
              ? "Live Backend Connected"
              : backendLive === false
                ? "Demo Preview (API Offline)"
                : "Checking API..."}
          </span>
          <button
            type="button"
            onClick={() => navigate("/incidents")}
            className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/5 transition-colors"
            title="View active operational incidents"
          >
            <span className="sr-only">View incidents</span>
            <Bell className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </header>
  );
}

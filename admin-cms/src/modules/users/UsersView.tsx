import { useEffect, useState } from "react";
import { Search, Shield, UserCheck, UserX, RefreshCw } from "lucide-react";
import { adminApi, type DataMode } from "@/api/adminApi";
import { useAuthStore, canModifySettingsOrUsers } from "@/core/authStore";

interface AdminUser {
  id: string;
  firebase_uid: string;
  email: string | null;
  full_name: string | null;
  is_guest: boolean;
  role: string;
  status: string;
  onboarding_completed: boolean;
  created_at: string | null;
}

const DEMO_USERS: AdminUser[] = [
  { id: "u-demo-1", firebase_uid: "fb-admin-1", email: "ops.lead@rydr.ng", full_name: "Tunde Bakare", is_guest: false, role: "administrator", status: "active", onboarding_completed: true, created_at: "2026-11-15T09:00:00Z" },
  { id: "u-demo-2", firebase_uid: "fb-sup-1", email: "supervisor@rydr.ng", full_name: "Chioma Nwosu", is_guest: false, role: "supervisor", status: "active", onboarding_completed: true, created_at: "2026-11-20T14:30:00Z" },
  { id: "u-demo-3", firebase_uid: "fb-rider-1", email: "commuter@example.com", full_name: "Sadiq Ibrahim", is_guest: false, role: "passenger", status: "active", onboarding_completed: true, created_at: "2026-12-01T08:12:00Z" },
  { id: "u-demo-4", firebase_uid: "guest-981a", email: null, full_name: "Guest User", is_guest: true, role: "passenger", status: "active", onboarding_completed: false, created_at: "2026-12-04T07:45:00Z" },
];

export function UsersView() {
  const { role: currentRole } = useAuthStore();
  const canEdit = canModifySettingsOrUsers(currentRole);

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<DataMode>("live_backend");
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadUsers = async () => {
    setLoading(true);
    setFeedback(null);
    try {
      const res = await adminApi.getUsers(query, roleFilter);
      setUsers(res.data || []);
      setMode("live_backend");
    } catch {
      const filtered = DEMO_USERS.filter((u) => {
        const matchesRole = roleFilter === "all" || u.role === roleFilter;
        const ql = query.trim().toLowerCase();
        const matchesQuery =
          !ql ||
          (u.full_name || "").toLowerCase().includes(ql) ||
          (u.email || "").toLowerCase().includes(ql) ||
          u.firebase_uid.toLowerCase().includes(ql);
        return matchesRole && matchesQuery;
      });
      setUsers(filtered);
      setMode("demo_preview");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, [roleFilter]);

  const handleUpdateUser = async (userId: string, patch: { role?: string; status?: string }) => {
    if (!canEdit) return;
    setFeedback(null);
    if (mode === "demo_preview") {
      setUsers((prev) => prev.map((u) => (u.id === userId ? { ...u, ...patch } : u)));
      setFeedback("Updated in local preview state (connect backend API to persist).");
      return;
    }
    try {
      await adminApi.updateUser(userId, patch);
      setFeedback("User record updated.");
      await loadUsers();
    } catch (e: any) {
      setFeedback(`Update failed: ${e.message}`);
    }
  };

  return (
    <div className="p-8 max-w-[1400px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-white tracking-tight">Users & Access Control</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Inspect Rydr commuters and administrative accounts, search users, and manage roles.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${mode === "live_backend" ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20" : "text-amber-400 bg-amber-500/10 border-amber-500/20"}`}>
            {mode === "live_backend" ? "Live Backend Data" : "Demonstration Data"}
          </span>
          <button
            onClick={loadUsers}
            className="flex items-center gap-2 bg-white/5 hover:bg-white/10 border border-white/10 text-white px-3 py-2 rounded-lg text-sm font-medium"
          >
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
        </div>
      </div>

      {!canEdit && (
        <div className="glass-panel p-4 rounded-xl border border-amber-500/30 bg-amber-500/5 flex items-center gap-3 text-amber-300 text-sm">
          <Shield className="w-4 h-4 shrink-0" />
          Read-only access under current role ({currentRole}). Switch to ADMINISTRATOR in Settings to modify roles or account status.
        </div>
      )}

      {feedback && (
        <div className="glass-panel px-4 py-3 rounded-xl border border-emerald-500/25 text-emerald-300 text-sm">
          {feedback}
        </div>
      )}

      <div className="glass-panel p-4 rounded-xl flex flex-wrap gap-3 items-center">
        <div className="flex items-center flex-1 min-w-[240px] gap-2">
          <Search className="w-4 h-4 text-zinc-400" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && loadUsers()}
            placeholder="Search by name, email, or UID..."
            className="bg-transparent border-none text-white text-sm flex-1 focus:outline-none placeholder:text-zinc-500"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value)}
          className="bg-zinc-900 border border-white/10 rounded-lg px-3 py-1.5 text-sm text-white"
        >
          <option value="all">All Roles</option>
          <option value="passenger">Passenger</option>
          <option value="operator">Operator</option>
          <option value="supervisor">Supervisor</option>
          <option value="administrator">Administrator</option>
          <option value="analyst">Analyst</option>
        </select>
        <button
          onClick={loadUsers}
          className="bg-emerald-600 hover:bg-emerald-500 text-white px-4 py-1.5 rounded-lg text-sm font-semibold"
        >
          Search
        </button>
      </div>

      <div className="glass-panel rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="border-b border-white/10 text-xs uppercase text-zinc-400 bg-white/[0.02]">
              <tr>
                <th className="px-5 py-3.5">User</th>
                <th className="px-5 py-3.5">Account Type</th>
                <th className="px-5 py-3.5">Role</th>
                <th className="px-5 py-3.5">Status</th>
                <th className="px-5 py-3.5">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5">
              {loading ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-zinc-400">Loading users...</td>
                </tr>
              ) : users.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-5 py-10 text-center text-zinc-400">No matching users found.</td>
                </tr>
              ) : (
                users.map((u) => (
                  <tr key={u.id} className="hover:bg-white/[0.02]">
                    <td className="px-5 py-4">
                      <div className="font-semibold text-white">{u.full_name || "Unnamed User"}</div>
                      <div className="text-xs text-zinc-400">{u.email || u.firebase_uid}</div>
                    </td>
                    <td className="px-5 py-4 text-zinc-300">
                      {u.is_guest ? "Guest Session" : "Registered"}
                    </td>
                    <td className="px-5 py-4">
                      <select
                        disabled={!canEdit}
                        value={u.role}
                        onChange={(e) => handleUpdateUser(u.id, { role: e.target.value })}
                        className="bg-zinc-900 border border-white/10 rounded-md px-2.5 py-1 text-xs text-white disabled:opacity-50"
                      >
                        <option value="passenger">passenger</option>
                        <option value="operator">operator</option>
                        <option value="supervisor">supervisor</option>
                        <option value="administrator">administrator</option>
                        <option value="analyst">analyst</option>
                      </select>
                    </td>
                    <td className="px-5 py-4">
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                          u.status === "active"
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-rose-500/15 text-rose-400"
                        }`}
                      >
                        {u.status}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      <button
                        disabled={!canEdit}
                        onClick={() =>
                          handleUpdateUser(u.id, { status: u.status === "active" ? "suspended" : "active" })
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-md border border-white/10 hover:bg-white/10 text-zinc-200 disabled:opacity-40"
                      >
                        {u.status === "active" ? (
                          <>
                            <UserX className="w-3.5 h-3.5 text-rose-400" /> Suspend
                          </>
                        ) : (
                          <>
                            <UserCheck className="w-3.5 h-3.5 text-emerald-400" /> Activate
                          </>
                        )}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

const API_BASE = (import.meta as any).env?.VITE_API_URL || 'http://localhost:8000/api/v1';

export type DataMode = 'live_backend' | 'demo_preview';

export interface ApiResult<T> {
  data: T;
  mode: DataMode;
  error?: string;
}

async function requestJson<T>(path: string, options?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options?.headers || {}),
      },
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json?.detail || json?.message || `HTTP ${res.status}`);
    }
    return json as T;
  } finally {
    clearTimeout(timeout);
  }
}

export const adminApi = {
  baseUrl: API_BASE,

  async getOverview() {
    return requestJson<{ success: boolean; data: any }>('/admin/overview');
  },
  async getMapTopology() {
    return requestJson<{ success: boolean; data: any }>('/admin/map/topology');
  },
  async getGraphSnapshots() {
    return requestJson<{ success: boolean; data: any[] }>('/admin/graph/snapshots');
  },
  async getGraphHealth() {
    return requestJson<any>('/admin/graph/health');
  },
  async buildGraph(sourceName: string = 'rydr_curated_lagos_v1') {
    return requestJson<any>(`/admin/graph/build?source_name=${encodeURIComponent(sourceName)}`, {
      method: 'POST',
    });
  },
  async activateSnapshot(snapshotId: string) {
    return requestJson<any>(`/admin/graph/activate/${encodeURIComponent(snapshotId)}`, {
      method: 'POST',
    });
  },
  async seedLagosBaseline() {
    return requestJson<any>('/admin/graph/seed-lagos?auto_build_and_activate=true', {
      method: 'POST',
    });
  },
  async getDataQuality() {
    return requestJson<{ success: boolean; data: any }>('/admin/quality');
  },
  async getDataSources() {
    return requestJson<{ success: boolean; data: any[] }>('/admin/data-sources');
  },
  async getIngestionJobs() {
    return requestJson<{ success: boolean; data: any[] }>('/admin/ingestion-jobs');
  },
  async getUsers(q?: string, role?: string) {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (role && role !== 'all') params.set('role', role);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return requestJson<{ success: boolean; data: any[] }>(`/admin/users${qs}`);
  },
  async updateUser(userId: string, payload: { role?: string; status?: string; full_name?: string }) {
    return requestJson<{ success: boolean; data: any }>(`/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async getCalendars() {
    return requestJson<{ success: boolean; data: any[] }>('/admin/schedules/calendars');
  },
  async createCalendar(payload: any) {
    return requestJson<{ success: boolean; data: any }>('/admin/schedules/calendars', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async getFrequencies() {
    return requestJson<{ success: boolean; data: { frequencies: any[]; routes: any[] } }>('/admin/schedules/frequencies');
  },
  async createFrequency(payload: { route_id: string; start_time: string; end_time: string; headway_minutes: number; is_peak: boolean }) {
    return requestJson<{ success: boolean; data: any }>('/admin/schedules/frequencies', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async getIncidents(status?: string) {
    const qs = status && status !== 'all' ? `?status=${encodeURIComponent(status)}` : '';
    return requestJson<{ success: boolean; data: any[] }>(`/admin/incidents${qs}`);
  },
  async createIncident(payload: any) {
    return requestJson<{ success: boolean; data: any }>('/admin/incidents', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  async updateIncident(incidentId: string, payload: { status?: string; severity?: string; description?: string }) {
    return requestJson<{ success: boolean; data: any }>(`/admin/incidents/${encodeURIComponent(incidentId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
  },
  async getSettings() {
    return requestJson<{ success: boolean; data: any[] }>('/admin/settings');
  },
  async updateSetting(key: string, payload: { value: any; category: string; description?: string; updated_by?: string }) {
    return requestJson<{ success: boolean; data: any }>(`/admin/settings/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },
};

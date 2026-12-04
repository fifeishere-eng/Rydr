export const MOCK_TRANSIT_ENV = {
  stops: [
    { id: "stop-1", name: "Oshodi Terminal", lat: 6.5540, lng: 3.3420, zone: "Mainland", type: "terminal" },
    { id: "stop-2", name: "Yaba", lat: 6.5167, lng: 3.3750, zone: "Mainland", type: "stop" },
    { id: "stop-3", name: "CMS", lat: 6.4531, lng: 3.3889, zone: "Island", type: "terminal" },
    { id: "stop-4", name: "Lekki Phase 1", lat: 6.4474, lng: 3.4723, zone: "Island", type: "stop" },
    { id: "stop-5", name: "Ikeja Terminal", lat: 6.6018, lng: 3.3515, zone: "Mainland", type: "terminal" },
    { id: "stop-6", name: "TBS (Tafawa Balewa Square)", lat: 6.4422, lng: 3.4005, zone: "Island", type: "terminal" }
  ],
  routes: [
    { id: "rt-red", name: "Red Line BRT", shortName: "BRT-R", color: "#EF4444", stops: ["stop-5", "stop-1", "stop-2", "stop-3"] },
    { id: "rt-blue", name: "Blue Line BRT", shortName: "BRT-B", color: "#3B82F6", stops: ["stop-1", "stop-3", "stop-4"] }
  ],
  vehicles: [
    { id: "bus-001", routeId: "rt-red", currentStopIndex: 1, nextStopIndex: 2, status: "in_transit", occupancy: 45, capacity: 60, lat: 6.5350, lng: 3.3585 },
    { id: "bus-002", routeId: "rt-blue", currentStopIndex: 0, nextStopIndex: 1, status: "boarding", occupancy: 12, capacity: 40, lat: 6.5540, lng: 3.3420 },
    { id: "bus-003", routeId: "rt-red", currentStopIndex: 3, nextStopIndex: null, status: "completed", occupancy: 0, capacity: 60, lat: 6.4531, lng: 3.3889 }
  ],
  incidents: [
    { id: "INC-2041", title: "Heavy Traffic on Third Mainland", severity: "High", status: "Active", routeIds: ["rt-red"], description: "Expect 20 min delays on Southbound routes." },
    { id: "INC-2042", title: "Terminal Maintenance", severity: "Low", status: "Scheduled", routeIds: ["rt-blue"], description: "Oshodi terminal lane 2 closed for repairs." }
  ],
  systemHealth: {
    activeVehicles: 124,
    totalRidersToday: 45200,
    onTimePerformance: 94.5,
    activeIncidents: 2
  }
};

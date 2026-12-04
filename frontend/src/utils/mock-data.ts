/**
 * Development & Offline Preview Dataset for Rydr (Lagos State).
 * Strictly isolated from live backend responses; only used when
 * `demoFallbackEnabled` is active in development environments.
 */
export const MOCK_TRANSIT_ENV = {
  stops: [
    { id: 'lag-oshodi', name: 'Oshodi Transport Interchange', lat: 6.5568, lng: 3.3488, zone: 'Oshodi-Isolo · Mainland', type: 'terminal' },
    { id: 'lag-yaba', name: 'Yaba Bus Terminal', lat: 6.5095, lng: 3.3711, zone: 'Lagos Mainland', type: 'terminal' },
    { id: 'lag-cms', name: 'CMS Bus Terminal', lat: 6.4531, lng: 3.3889, zone: 'Lagos Island', type: 'terminal' },
    { id: 'lag-lekki1', name: 'Lekki Phase 1 (Admiralty Way)', lat: 6.4474, lng: 3.4723, zone: 'Eti-Osa · Island', type: 'hub' },
    { id: 'lag-ikeja', name: 'Ikeja Bus Terminal', lat: 6.6018, lng: 3.3515, zone: 'Ikeja · Mainland', type: 'terminal' },
    { id: 'lag-vi', name: 'Victoria Island (Adeola Odeku)', lat: 6.4281, lng: 3.4219, zone: 'Eti-Osa · Island', type: 'hub' },
    { id: 'lag-ikorodu', name: 'Ikorodu Terminal', lat: 6.6194, lng: 3.5105, zone: 'Ikorodu', type: 'terminal' },
    { id: 'lag-berger', name: 'Ojodu Berger Terminal', lat: 6.6472, lng: 3.3735, zone: 'Ikeja · North', type: 'terminal' },
    { id: 'lag-surulere', name: 'Stadium Surulere', lat: 6.4972, lng: 3.3621, zone: 'Surulere · Mainland', type: 'hub' },
    { id: 'lag-obalende', name: 'Obalende Bus Park', lat: 6.4494, lng: 3.4126, zone: 'Ikoyi-Obalende', type: 'terminal' },
    { id: 'lag-ajah', name: 'Ajah Jubilee Bridge', lat: 6.4698, lng: 3.5852, zone: 'Eti-Osa · East', type: 'terminal' },
    { id: 'lag-festac', name: 'Festac First Gate', lat: 6.4664, lng: 3.2835, zone: 'Amuwo-Odofin', type: 'stop' },
  ],
  routes: [
    { id: 'brt-ikorodu-cms', name: 'Ikorodu – CMS BRT Corridor', shortName: 'BRT-1', color: '#2563EB', stops: ['lag-ikorodu', 'lag-oshodi', 'lag-yaba', 'lag-cms'] },
    { id: 'danfo-cms-lekki-ajah', name: 'CMS – VI – Lekki – Ajah Danfo', shortName: 'DF-301', color: '#D97706', stops: ['lag-cms', 'lag-vi', 'lag-lekki1', 'lag-ajah'] },
  ],
  vehicles: [
    { id: 'demo-bus-001', routeId: 'brt-ikorodu-cms', currentStopIndex: 1, nextStopIndex: 2, status: 'in_transit', occupancy: 42, capacity: 60, lat: 6.535, lng: 3.3585 },
    { id: 'demo-bus-002', routeId: 'danfo-cms-lekki-ajah', currentStopIndex: 0, nextStopIndex: 1, status: 'boarding', occupancy: 10, capacity: 14, lat: 6.4531, lng: 3.3889 },
  ],
  incidents: [
    { id: 'INC-DEMO-1', title: 'Heavy Traffic on Third Mainland Bridge', severity: 'High', status: 'Active', routeIds: ['bus-oshodi-ajah'], description: 'Demonstration alert: expect 15–25 min delays southbound.' },
    { id: 'INC-DEMO-2', title: 'Oshodi Terminal Bay 2 Maintenance', severity: 'Low', status: 'Scheduled', routeIds: ['brt-oshodi-tbs'], description: 'Demonstration alert: boarding shifted to Bay 3.' },
  ],
  systemHealth: {
    activeVehicles: 124,
    totalRidersToday: 45200,
    onTimePerformance: 94.5,
    activeIncidents: 2,
  },
};

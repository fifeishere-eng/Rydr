import { BrowserRouter as Router, Routes, Route } from "react-router-dom";
import { Layout } from "./components/layout/Layout";
import { DashboardView } from "./modules/dashboard/DashboardView";
import { OperationsMapView } from "./modules/operations/OperationsMapView";
import { GraphView } from "./modules/graph/components/GraphView";
import { DataQualityView } from "./modules/quality/DataQualityView";
import { SchedulesView } from "./modules/schedules/SchedulesView";
import { AnalyticsView } from "./modules/analytics/AnalyticsView";
import { IncidentsView } from "./modules/incidents/IncidentsView";
import { UsersView } from "./modules/users/UsersView";
import { SettingsView } from "./modules/settings/SettingsView";

function App() {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<Layout />}>
          <Route index element={<DashboardView />} />
          <Route path="operations" element={<OperationsMapView />} />
          <Route path="graph" element={<GraphView />} />
          <Route path="quality" element={<DataQualityView />} />
          <Route path="schedules" element={<SchedulesView />} />
          <Route path="analytics" element={<AnalyticsView />} />
          <Route path="incidents" element={<IncidentsView />} />
          <Route path="users" element={<UsersView />} />
          <Route path="settings" element={<SettingsView />} />
        </Route>
      </Routes>
    </Router>
  );
}

export default App;

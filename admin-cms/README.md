# Rydr Operations CMS

Web-based transit operations control center for **Rydr** (Lagos State public transportation discovery, routing, and navigation platform).

## Capabilities
- **Live Operations Center**: System health, real-time KPIs, Lagos MapLibre overview, and global operational timeline.
- **Operations Map**: Live topology rendering with MapLibre layer visibility controls (`Route Topology`, `Transit Stops`, `Active Incidents`, `Demo Vehicles`).
- **Network Graph Digital Twin**: Compile, validate (`GraphQualityAssessor`), and activate routing graph snapshots via `CommandFramework` and `AdminEventBus`.
- **Data Quality & Provenance**: Monitor missing coordinates, duplicate/isolated stops, unverified or stale fares, Lagos LGA coverage, ingestion jobs, and provider licensing status.
- **Schedules, Incidents, Users & Settings**: Full operational management with RBAC enforcement (`ADMINISTRATOR`, `SUPERVISOR`, `OPERATOR`, `ANALYST`).

## Configuration
Copy `.env.example` to `.env` and set `VITE_API_URL` (defaults to `http://localhost:8000/api/v1`).

## Commands
```bash
npm install
npm run dev
npm run build
```

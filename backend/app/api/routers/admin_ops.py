import datetime
import uuid
from typing import List, Optional, Any, Dict
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import require_admin_api_key
from app.models.user import User
from app.models.transit import (
    BusStop,
    Route,
    Edge,
    ServiceCalendar,
    FrequencyRecord,
    DataSource,
    IngestionJob,
)
from app.models.graph import GraphSnapshot
from app.models.journey import Journey
from app.models.operations import OperationalIncident, OperationalSetting, TelemetryRecord
from app.services.graph.quality import GraphQualityAssessor
from app.services.pipeline.adapters import EXTERNAL_PROVIDER_CATALOG
from app.services.location_service import extract_coords

router = APIRouter(
    prefix="/admin",
    tags=["Admin Operations"],
    dependencies=[Depends(require_admin_api_key)],
)


# --- Schemas ---
class AdminUserUpdateRequest(BaseModel):
    role: Optional[str] = None
    status: Optional[str] = None
    full_name: Optional[str] = None


class CalendarCreateRequest(BaseModel):
    code: str = Field(..., min_length=2)
    name: str = Field(..., min_length=2)
    description: Optional[str] = None
    city: str = "Lagos"
    monday: bool = True
    tuesday: bool = True
    wednesday: bool = True
    thursday: bool = True
    friday: bool = True
    saturday: bool = False
    sunday: bool = False
    status: str = "active"


class FrequencyCreateRequest(BaseModel):
    route_id: str
    start_time: str = "06:00"
    end_time: str = "22:00"
    headway_minutes: int = Field(..., ge=1, le=180)
    is_peak: bool = False


class IncidentCreateRequest(BaseModel):
    title: str = Field(..., min_length=3)
    description: Optional[str] = None
    severity: str = "Medium"
    status: str = "Active"
    city: str = "Lagos"
    affected_route_ids: List[str] = Field(default_factory=list)
    latitude: Optional[float] = None
    longitude: Optional[float] = None
    reported_by: Optional[str] = "Operations"


class IncidentUpdateRequest(BaseModel):
    status: Optional[str] = None
    severity: Optional[str] = None
    description: Optional[str] = None


class SettingUpdateRequest(BaseModel):
    value: Any
    category: str = "general"
    description: Optional[str] = None
    updated_by: Optional[str] = "admin"


# --- Overview & Map Topology ---
@router.get("/overview")
def get_admin_overview(db: Session = Depends(get_db)):
    active_snapshot = db.query(GraphSnapshot).filter(GraphSnapshot.status == "Active").first()
    active_incidents = db.query(OperationalIncident).filter(OperationalIncident.status.in_(["Active", "Investigating"])).count()
    active_journeys = db.query(Journey).filter(Journey.status == "ACTIVE").count()
    total_users = db.query(User).count()
    total_stops = db.query(BusStop).filter(BusStop.status == "active").count()
    total_routes = db.query(Route).filter(Route.status == "active").count()
    total_edges = db.query(Edge).filter(Edge.status == "active").count()
    telemetry_count = db.query(TelemetryRecord).count()

    return {
        "success": True,
        "data": {
            "active_journeys": active_journeys,
            "total_users": total_users,
            "active_stops": total_stops,
            "active_routes": total_routes,
            "active_edges": total_edges,
            "active_incidents": active_incidents,
            "telemetry_events": telemetry_count,
            "active_snapshot": {
                "id": active_snapshot.id,
                "topology_version": active_snapshot.topology_version,
                "temporal_version": active_snapshot.temporal_version,
                "statistics": active_snapshot.graph_statistics,
            }
            if active_snapshot
            else None,
            "data_mode": "live_backend",
        },
    }


@router.get("/map/topology")
def get_map_topology(db: Session = Depends(get_db)):
    stops = db.query(BusStop).filter(BusStop.status == "active").all()
    routes = db.query(Route).filter(Route.status == "active").all()
    edges = db.query(Edge).filter(Edge.status == "active").all()
    incidents = db.query(OperationalIncident).filter(OperationalIncident.status != "Resolved").all()

    stop_coords = {}
    stop_features = []
    for s in stops:
        lat, lng = extract_coords(s)
        if lat is None or lng is None:
            continue
        stop_coords[s.id] = (lng, lat)
        stop_features.append(
            {
                "id": s.id,
                "name": s.name,
                "lat": lat,
                "lng": lng,
                "area": s.administrative_area or s.city,
                "stop_type": s.stop_type,
                "verification_status": s.verification_status,
            }
        )

    route_map = {r.id: r for r in routes}
    edge_features = []
    for e in edges:
        if e.origin_stop_id in stop_coords and e.dest_stop_id in stop_coords:
            rt = route_map.get(e.route_id)
            edge_features.append(
                {
                    "id": e.id,
                    "route_id": e.route_id,
                    "route_name": rt.name if rt else e.transport_type.upper(),
                    "mode": e.transport_type,
                    "coordinates": [list(stop_coords[e.origin_stop_id]), list(stop_coords[e.dest_stop_id])],
                }
            )

    incident_features = [
        {
            "id": inc.id,
            "code": inc.code,
            "title": inc.title,
            "severity": inc.severity,
            "status": inc.status,
            "lat": inc.latitude,
            "lng": inc.longitude,
        }
        for inc in incidents
        if inc.latitude is not None and inc.longitude is not None
    ]

    return {
        "success": True,
        "data": {
            "stops": stop_features,
            "edges": edge_features,
            "incidents": incident_features,
            "data_mode": "live_backend",
        },
    }


# --- Users ---
@router.get("/users")
def list_users(q: Optional[str] = Query(default=None), role: Optional[str] = Query(default=None), db: Session = Depends(get_db)):
    query = db.query(User)
    if role and role != "all":
        query = query.filter(User.role == role.lower())
    users = query.order_by(User.created_at.desc()).limit(200).all()
    if q:
        ql = q.lower().strip()
        users = [
            u
            for u in users
            if (u.full_name and ql in u.full_name.lower())
            or (u.email and ql in u.email.lower())
            or ql in u.firebase_uid.lower()
        ]
    return {
        "success": True,
        "data": [
            {
                "id": u.id,
                "firebase_uid": u.firebase_uid,
                "email": u.email,
                "full_name": u.full_name,
                "is_guest": u.is_guest,
                "role": u.role,
                "status": u.status,
                "onboarding_completed": u.onboarding_completed,
                "created_at": u.created_at.isoformat() if u.created_at else None,
            }
            for u in users
        ],
    }


@router.patch("/users/{user_id}")
def update_user_admin(user_id: str, req: AdminUserUpdateRequest, db: Session = Depends(get_db)):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    allowed_roles = {"passenger", "operator", "supervisor", "administrator", "analyst"}
    allowed_statuses = {"active", "suspended", "deleted"}

    if req.role is not None:
        role_l = req.role.lower()
        if role_l not in allowed_roles:
            raise HTTPException(status_code=400, detail=f"Invalid role: {req.role}")
        user.role = role_l
    if req.status is not None:
        st_l = req.status.lower()
        if st_l not in allowed_statuses:
            raise HTTPException(status_code=400, detail=f"Invalid status: {req.status}")
        user.status = st_l
    if req.full_name is not None:
        user.full_name = req.full_name

    db.commit()
    db.refresh(user)
    return {
        "success": True,
        "data": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "role": user.role,
            "status": user.status,
        },
    }


# --- Schedules & Frequencies ---
@router.get("/schedules/calendars")
def list_calendars(db: Session = Depends(get_db)):
    cals = db.query(ServiceCalendar).order_by(ServiceCalendar.created_at.desc()).all()
    return {
        "success": True,
        "data": [
            {
                "id": c.id,
                "code": c.code,
                "name": c.name,
                "description": c.description,
                "city": c.city,
                "days": {
                    "mon": c.monday,
                    "tue": c.tuesday,
                    "wed": c.wednesday,
                    "thu": c.thursday,
                    "fri": c.friday,
                    "sat": c.saturday,
                    "sun": c.sunday,
                },
                "status": c.status,
            }
            for c in cals
        ],
    }


@router.post("/schedules/calendars")
def create_calendar(req: CalendarCreateRequest, db: Session = Depends(get_db)):
    existing = db.query(ServiceCalendar).filter(ServiceCalendar.code == req.code).first()
    if existing:
        raise HTTPException(status_code=400, detail=f"Calendar code '{req.code}' already exists.")
    cal = ServiceCalendar(**req.model_dump())
    db.add(cal)
    db.commit()
    db.refresh(cal)
    return {"success": True, "data": {"id": cal.id, "code": cal.code, "name": cal.name, "status": cal.status}}


@router.get("/schedules/frequencies")
def list_frequencies(db: Session = Depends(get_db)):
    rows = (
        db.query(FrequencyRecord, Route)
        .join(Route, FrequencyRecord.route_id == Route.id)
        .order_by(Route.name.asc())
        .all()
    )
    routes = db.query(Route).filter(Route.status == "active").all()
    return {
        "success": True,
        "data": {
            "frequencies": [
                {
                    "id": fr.id,
                    "route_id": fr.route_id,
                    "route_name": rt.name,
                    "transport_type": rt.transport_type,
                    "start_time": fr.start_time,
                    "end_time": fr.end_time,
                    "headway_minutes": fr.headway_minutes,
                    "is_peak": fr.is_peak,
                }
                for fr, rt in rows
            ],
            "routes": [
                {
                    "id": r.id,
                    "code": r.code,
                    "name": r.name,
                    "transport_type": r.transport_type,
                    "operating_hours_start": r.operating_hours_start,
                    "operating_hours_end": r.operating_hours_end,
                    "frequency_minutes": r.frequency_minutes,
                }
                for r in routes
            ],
        },
    }


@router.post("/schedules/frequencies")
def create_frequency(req: FrequencyCreateRequest, db: Session = Depends(get_db)):
    rt = db.query(Route).filter(Route.id == req.route_id).first()
    if not rt:
        raise HTTPException(status_code=404, detail="Route not found")
    fr = FrequencyRecord(
        route_id=req.route_id,
        start_time=req.start_time,
        end_time=req.end_time,
        headway_minutes=req.headway_minutes,
        is_peak=req.is_peak,
    )
    rt.frequency_minutes = req.headway_minutes
    rt.operating_hours_start = req.start_time
    rt.operating_hours_end = req.end_time
    db.add(fr)
    db.commit()
    db.refresh(fr)
    return {"success": True, "data": {"id": fr.id, "route_id": fr.route_id, "headway_minutes": fr.headway_minutes}}


# --- Incidents ---
@router.get("/incidents")
def list_incidents(status: Optional[str] = Query(default=None), db: Session = Depends(get_db)):
    query = db.query(OperationalIncident)
    if status and status != "all":
        query = query.filter(OperationalIncident.status == status)
    incidents = query.order_by(OperationalIncident.created_at.desc()).all()
    return {
        "success": True,
        "data": [
            {
                "id": inc.id,
                "code": inc.code,
                "title": inc.title,
                "description": inc.description,
                "severity": inc.severity,
                "status": inc.status,
                "city": inc.city,
                "routeIds": inc.affected_route_ids or [],
                "latitude": inc.latitude,
                "longitude": inc.longitude,
                "reportedBy": inc.reported_by,
                "createdAt": inc.created_at.isoformat() if inc.created_at else None,
            }
            for inc in incidents
        ],
    }


@router.post("/incidents")
def create_incident(req: IncidentCreateRequest, db: Session = Depends(get_db)):
    code = f"INC-{uuid.uuid4().hex[:6].upper()}"
    inc = OperationalIncident(
        code=code,
        title=req.title,
        description=req.description,
        severity=req.severity,
        status=req.status,
        city=req.city,
        affected_route_ids=req.affected_route_ids,
        latitude=req.latitude,
        longitude=req.longitude,
        reported_by=req.reported_by,
    )
    db.add(inc)
    db.commit()
    db.refresh(inc)
    return {
        "success": True,
        "data": {
            "id": inc.id,
            "code": inc.code,
            "title": inc.title,
            "severity": inc.severity,
            "status": inc.status,
            "routeIds": inc.affected_route_ids or [],
        },
    }


@router.patch("/incidents/{incident_id}")
def update_incident(incident_id: str, req: IncidentUpdateRequest, db: Session = Depends(get_db)):
    inc = db.query(OperationalIncident).filter(
        (OperationalIncident.id == incident_id) | (OperationalIncident.code == incident_id)
    ).first()
    if not inc:
        raise HTTPException(status_code=404, detail="Incident not found")
    if req.status is not None:
        inc.status = req.status
        if req.status == "Resolved":
            inc.resolved_at = datetime.datetime.now(datetime.timezone.utc)
    if req.severity is not None:
        inc.severity = req.severity
    if req.description is not None:
        inc.description = req.description
    db.commit()
    db.refresh(inc)
    return {"success": True, "data": {"id": inc.id, "code": inc.code, "status": inc.status, "severity": inc.severity}}


# --- Data Sources, Ingestion Jobs & Quality ---
@router.get("/data-sources")
def list_data_sources(db: Session = Depends(get_db)):
    db_sources = {ds.code: ds for ds in db.query(DataSource).all()}
    merged = []
    for cat in EXTERNAL_PROVIDER_CATALOG:
        rec = db_sources.get(cat["code"])
        merged.append(
            {
                **cat,
                "status": rec.status if rec else cat["status"],
                "last_synced_at": rec.last_synced_at.isoformat() if (rec and rec.last_synced_at) else None,
            }
        )
    for code, rec in db_sources.items():
        if not any(m["code"] == code for m in merged):
            merged.append(
                {
                    "code": rec.code,
                    "name": rec.name,
                    "source_type": rec.source_type,
                    "license": rec.license,
                    "attribution": rec.attribution,
                    "coverage_area": rec.coverage_area,
                    "status": rec.status,
                    "last_synced_at": rec.last_synced_at.isoformat() if rec.last_synced_at else None,
                }
            )
    return {"success": True, "data": merged}


@router.get("/ingestion-jobs")
def list_ingestion_jobs(db: Session = Depends(get_db)):
    jobs = db.query(IngestionJob).order_by(IngestionJob.started_at.desc()).limit(30).all()
    return {
        "success": True,
        "data": [
            {
                "id": j.id,
                "source_name": j.source_name,
                "import_method": j.import_method,
                "status": j.status,
                "records_received": j.records_received,
                "records_imported": j.records_imported,
                "records_skipped": j.records_skipped,
                "conflicts_detected": j.conflicts_detected,
                "quality_score": j.quality_score,
                "error_summary": j.error_summary,
                "started_at": j.started_at.isoformat() if j.started_at else None,
                "completed_at": j.completed_at.isoformat() if j.completed_at else None,
            }
            for j in jobs
        ],
    }


@router.get("/quality")
def get_admin_data_quality(db: Session = Depends(get_db)):
    return {"success": True, "data": GraphQualityAssessor.assess_database_quality(db)}


# --- Settings ---
DEFAULT_OPERATIONAL_SETTINGS: Dict[str, Dict[str, Any]] = {
    "max_snap_distance_meters": {
        "value": 1000,
        "category": "routing",
        "description": "Maximum distance (meters) to snap user GPS coordinates to an active transit stop.",
    },
    "route_expiry_minutes": {
        "value": 15,
        "category": "routing",
        "description": "Minutes before generated route recommendations expire and require refresh.",
    },
    "fare_staleness_days": {
        "value": 90,
        "category": "data_quality",
        "description": "Days before unverified fare records are flagged as outdated in quality monitoring.",
    },
    "telemetry_raw_gps_stripping": {
        "value": True,
        "category": "privacy",
        "description": "Enforce server-side removal of raw GPS coordinates from incoming telemetry batches.",
    },
    "default_operating_city": {
        "value": "Lagos",
        "category": "operations",
        "description": "Default city scope for operations dashboard and network graph views.",
    },
}


@router.get("/settings")
def list_settings(db: Session = Depends(get_db)):
    rows = {s.key: s for s in db.query(OperationalSetting).all()}
    result = []
    for key, default in DEFAULT_OPERATIONAL_SETTINGS.items():
        row = rows.get(key)
        result.append(
            {
                "key": key,
                "value": row.value if row is not None else default["value"],
                "category": row.category if row is not None else default["category"],
                "description": row.description if row is not None else default["description"],
                "updated_by": row.updated_by if row is not None else "system_default",
                "updated_at": row.updated_at.isoformat() if (row and row.updated_at) else None,
            }
        )
    for key, row in rows.items():
        if key not in DEFAULT_OPERATIONAL_SETTINGS:
            result.append(
                {
                    "key": key,
                    "value": row.value,
                    "category": row.category,
                    "description": row.description,
                    "updated_by": row.updated_by,
                    "updated_at": row.updated_at.isoformat() if row.updated_at else None,
                }
            )
    return {"success": True, "data": result}


@router.put("/settings/{key}")
def upsert_setting(key: str, req: SettingUpdateRequest, db: Session = Depends(get_db)):
    row = db.query(OperationalSetting).filter(OperationalSetting.key == key).first()
    if row is None:
        row = OperationalSetting(
            key=key,
            value=req.value,
            category=req.category,
            description=req.description,
            updated_by=req.updated_by,
        )
        db.add(row)
    else:
        row.value = req.value
        row.category = req.category
        if req.description is not None:
            row.description = req.description
        row.updated_by = req.updated_by
    db.commit()
    db.refresh(row)
    return {
        "success": True,
        "data": {
            "key": row.key,
            "value": row.value,
            "category": row.category,
            "updated_by": row.updated_by,
        },
    }

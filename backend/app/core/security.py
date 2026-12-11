import hmac
import json
import os
from typing import Optional
from fastapi import Depends, Header, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from app.core.config import settings
from app.core.logging import logger

firebase_admin = None
firebase_auth = None
FIREBASE_AVAILABLE = False


def initialize_firebase_admin() -> bool:
    """
    Initialize Firebase Admin SDK once using either:
    - `FIREBASE_SERVICE_ACCOUNT` (inline JSON or file path), or
    - `GOOGLE_APPLICATION_CREDENTIALS` (file path / ADC).
    """
    global firebase_admin, firebase_auth, FIREBASE_AVAILABLE

    try:
        import firebase_admin as _firebase_admin
        from firebase_admin import auth as _firebase_auth, credentials as _firebase_credentials

        firebase_admin = _firebase_admin
        firebase_auth = _firebase_auth

        if firebase_admin._apps:
            FIREBASE_AVAILABLE = True
            return True

        sa_value = (settings.FIREBASE_SERVICE_ACCOUNT or "").strip()
        adc_path = (os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "").strip()
        project_id = (settings.FIREBASE_PROJECT_ID or "").strip()
        app_options = {"projectId": project_id} if project_id else None

        if sa_value:
            if sa_value.startswith("{"):
                cred_data = json.loads(sa_value)
                cred = _firebase_credentials.Certificate(cred_data)
                if not project_id and cred_data.get("project_id"):
                    app_options = {"projectId": str(cred_data["project_id"]).strip()}
            elif os.path.isfile(sa_value):
                cred = _firebase_credentials.Certificate(sa_value)
            else:
                raise FileNotFoundError("Configured FIREBASE_SERVICE_ACCOUNT path does not exist")
            firebase_admin.initialize_app(cred, options=app_options)
            FIREBASE_AVAILABLE = True
            return True

        if adc_path and os.path.isfile(adc_path):
            firebase_admin.initialize_app(options=app_options)
            FIREBASE_AVAILABLE = True
            return True

        FIREBASE_AVAILABLE = False
        return False
    except Exception as exc:
        logger.warning("Firebase Admin initialization skipped or failed (%s)", exc.__class__.__name__)
        FIREBASE_AVAILABLE = False
        return False


initialize_firebase_admin()

security = HTTPBearer(auto_error=False)


def _auth_exception_detail(exc: Exception) -> str:
    cls_name = exc.__class__.__name__.lower()
    message = str(exc).lower()
    if "expired" in cls_name or "expired" in message:
        return "Authentication token has expired"
    if "revoked" in cls_name or "revoked" in message:
        return "Authentication token has been revoked"
    return "Invalid authentication credentials"


def verify_token(credentials: HTTPAuthorizationCredentials = Depends(security)):
    if credentials is None or not credentials.credentials.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication credentials were not provided",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = credentials.credentials.strip()

    # Explicit opt-in dev token format ONLY when ALLOW_DEV_AUTH_HEADER=true in non-production
    if (
        settings.ALLOW_DEV_AUTH_HEADER
        and settings.ENVIRONMENT != "production"
        and token.startswith("dev:")
    ):
        parts = token.split(":")
        uid = parts[1] if len(parts) > 1 and parts[1] else "dev-user"
        role = parts[2] if len(parts) > 2 and parts[2] else "passenger"
        return {
            "uid": uid,
            "email": f"{uid}@dev.rydr.local",
            "roles": [role],
            "auth_mode": "dev",
        }

    if not FIREBASE_AVAILABLE or firebase_auth is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication provider (Firebase Admin) is not configured in this environment",
        )

    try:
        decoded_token = firebase_auth.verify_id_token(token)
        if not isinstance(decoded_token, dict):
            raise ValueError("Decoded token payload is not a mapping")

        uid = (
            decoded_token.get("uid")
            or decoded_token.get("user_id")
            or decoded_token.get("sub")
        )
        if not uid or not str(uid).strip():
            raise ValueError("Decoded token missing subject UID")

        configured_project = (settings.FIREBASE_PROJECT_ID or "").strip()
        token_aud = decoded_token.get("aud")
        if configured_project and token_aud and str(token_aud).strip() != configured_project:
            raise ValueError("Token audience does not match configured Firebase project")

        normalized = dict(decoded_token)
        normalized["uid"] = str(uid).strip()
        return normalized
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=_auth_exception_detail(exc),
            headers={"WWW-Authenticate": "Bearer"},
        )


def get_current_user(decoded_token: dict = Depends(verify_token)):
    uid = decoded_token.get("uid")
    if not uid:
        raise HTTPException(status_code=401, detail="User not found")
    return decoded_token


def get_optional_current_user(
    request: Request,
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
) -> Optional[dict]:
    """
    Optional authentication for public transit discovery and routing endpoints:
    - Missing Authorization header -> returns None (allows guest/anonymous transit access).
    - Present Authorization header -> enforces full token validation and raises 401/503 on
      malformed, invalid, expired, or unverified tokens (never silently downgrades to anonymous).
    """
    raw_auth = request.headers.get("authorization")
    if raw_auth is None or not raw_auth.strip():
        return None
    if credentials is None or not credentials.credentials.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    decoded = verify_token(credentials)
    return get_current_user(decoded)


def require_admin_api_key(
    x_rydr_admin_key: Optional[str] = Header(default=None, alias="X-Rydr-Admin-Key"),
) -> None:
    """
    Server-side API key guard for /api/v1/admin/* and /api/v1/admin/graph/* endpoints.
    - Fails closed (503) if RYDR_ADMIN_API_KEY is missing or blank.
    - Rejects requests without X-Rydr-Admin-Key (401).
    - Rejects mismatched keys (403) using constant-time comparison.
    - Never logs or echoes key material.
    """
    configured_key = (settings.RYDR_ADMIN_API_KEY or "").strip()
    if not configured_key:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Admin API authentication is not configured in this environment",
        )

    if x_rydr_admin_key is None or not x_rydr_admin_key.strip():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing admin API key",
        )

    if not hmac.compare_digest(
        x_rydr_admin_key.encode("utf-8"),
        configured_key.encode("utf-8"),
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Invalid admin API key",
        )


def require_role(required_role: str):
    def role_checker(current_user: dict = Depends(get_current_user)):
        user_roles = [r.lower() for r in current_user.get("roles", [])]
        req = required_role.lower()
        if req not in user_roles and "superadmin" not in user_roles and "administrator" not in user_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Not enough permissions",
            )
        return current_user

    return role_checker

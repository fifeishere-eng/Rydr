import json
import os
from typing import Optional
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from app.core.config import settings
from app.core.logging import logger

firebase_admin = None
firebase_auth = None
FIREBASE_AVAILABLE = False

try:
    import firebase_admin as _firebase_admin
    from firebase_admin import auth as _firebase_auth, credentials as _firebase_credentials

    firebase_admin = _firebase_admin
    firebase_auth = _firebase_auth

    if firebase_admin._apps:
        FIREBASE_AVAILABLE = True
    else:
        sa_value = (settings.FIREBASE_SERVICE_ACCOUNT or "").strip()
        adc_path = (os.environ.get("GOOGLE_APPLICATION_CREDENTIALS") or "").strip()

        if sa_value:
            if sa_value.startswith("{"):
                cred = _firebase_credentials.Certificate(json.loads(sa_value))
            elif os.path.isfile(sa_value):
                cred = _firebase_credentials.Certificate(sa_value)
            else:
                raise FileNotFoundError("Configured FIREBASE_SERVICE_ACCOUNT path does not exist")
            firebase_admin.initialize_app(cred)
            FIREBASE_AVAILABLE = True
        elif adc_path and os.path.isfile(adc_path):
            firebase_admin.initialize_app()
            FIREBASE_AVAILABLE = True
        else:
            FIREBASE_AVAILABLE = False
except Exception as exc:
    logger.warning("Firebase Admin initialization skipped or failed (%s)", exc.__class__.__name__)
    FIREBASE_AVAILABLE = False

security = HTTPBearer(auto_error=False)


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
        return decoded_token
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication credentials",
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

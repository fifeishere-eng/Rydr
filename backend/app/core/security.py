from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from app.core.config import settings

try:
    import firebase_admin
    from firebase_admin import auth as firebase_auth

    try:
        firebase_admin.initialize_app()
    except ValueError:
        pass
    FIREBASE_AVAILABLE = True
except Exception:
    firebase_admin = None
    firebase_auth = None
    FIREBASE_AVAILABLE = False

security = HTTPBearer(auto_error=False)


def verify_token(credentials: HTTPAuthorizationCredentials = Depends(security)):
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication credentials were not provided",
            headers={"WWW-Authenticate": "Bearer"},
        )

    token = credentials.credentials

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

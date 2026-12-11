import uuid
from typing import Optional
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.models.journey import Journey
from app.models.location import RecentDestination, SavedLocation
from app.models.search import SearchHistory
from app.models.user import User, UserPreference
from app.schemas.user import UserCreate, UserUpdate
from app.core.exceptions import BusRideException


def _normalize_email(email: Optional[str]) -> Optional[str]:
    if not email:
        return None
    cleaned = str(email).strip().lower()
    return cleaned or None


def _is_safe_legacy_dev_migration(existing_user: User, email_verified: bool) -> bool:
    """
    Permits migrating an existing account onto a new verified Firebase UID ONLY when:
    1. The incoming verified token proves email ownership (`email_verified=True`), AND
    2. The existing DB row is an active legacy synthetic/dev account (`user_*`, `dev:*`, `mock-*`),
       never an account already bound to another real Firebase UID or disabled/suspended.
    """
    if not email_verified:
        return False
    status = (existing_user.status or "active").strip().lower()
    if status != "active":
        return False

    uid = (existing_user.firebase_uid or "").strip()
    provider = (existing_user.auth_provider or "").strip().lower()
    is_legacy_uid = (
        uid.startswith("user_")
        or uid.startswith("dev:")
        or uid.startswith("dev-")
        or uid.startswith("mock-")
    )
    is_legacy_provider = provider in ("", "email", "dev", "legacy", "mock")
    return is_legacy_uid and is_legacy_provider


class AuthService:
    def __init__(self, db: Session):
        self.db = db

    def get_user_by_firebase_uid(self, firebase_uid: str) -> Optional[User]:
        return self.db.query(User).filter(User.firebase_uid == firebase_uid).first()

    def get_user_by_email(self, email: Optional[str]) -> Optional[User]:
        normalized = _normalize_email(email)
        if not normalized:
            return None
        return (
            self.db.query(User)
            .filter(func.lower(User.email) == normalized)
            .first()
        )

    def _raise_email_conflict(self, email_verified: bool) -> None:
        if not email_verified:
            raise BusRideException(
                message=(
                    "An account with this email already exists. Verify your email address or "
                    "sign in with your original sign-in method before linking accounts."
                ),
                status_code=409,
                details={"code": "EMAIL_OWNERSHIP_UNVERIFIED"},
            )
        raise BusRideException(
            message=(
                "An account with this email is already registered under a different sign-in "
                "identity. Sign in with your original provider or contact support."
            ),
            status_code=409,
            details={"code": "EMAIL_ACCOUNT_CONFLICT"},
        )

    def _migrate_legacy_user_to_firebase_uid(
        self, existing_user: User, user_in: UserCreate
    ) -> User:
        existing_user.firebase_uid = user_in.firebase_uid
        existing_user.is_guest = False
        normalized_email = _normalize_email(user_in.email)
        if normalized_email:
            existing_user.email = normalized_email
        if user_in.auth_provider:
            existing_user.auth_provider = user_in.auth_provider
        if user_in.full_name and not existing_user.full_name:
            existing_user.full_name = user_in.full_name
        return existing_user

    def sync_user(self, user_in: UserCreate, email_verified: bool = False) -> User:
        if not user_in.firebase_uid:
            raise BusRideException(message="Verified Firebase UID is required", status_code=401)

        normalized_email = _normalize_email(user_in.email)
        user = self.get_user_by_firebase_uid(user_in.firebase_uid)
        if not user:
            existing_by_email = self.get_user_by_email(normalized_email)
            if existing_by_email:
                if _is_safe_legacy_dev_migration(existing_by_email, email_verified):
                    migrated = self._migrate_legacy_user_to_firebase_uid(existing_by_email, user_in)
                    self.db.commit()
                    self.db.refresh(migrated)
                    return migrated
                self._raise_email_conflict(email_verified)

            user = User(
                firebase_uid=user_in.firebase_uid,
                email=normalized_email,
                full_name=user_in.full_name,
                is_guest=user_in.is_guest,
                auth_provider=user_in.auth_provider,
                onboarding_completed=False,
            )
            self.db.add(user)
            self.db.commit()
            self.db.refresh(user)
        else:
            changed = False
            if normalized_email and (user.email or "").strip().lower() != normalized_email:
                email_owner = self.get_user_by_email(normalized_email)
                if email_owner and email_owner.id != user.id:
                    self._raise_email_conflict(email_verified)
                user.email = normalized_email
                changed = True
            if user_in.full_name and user.full_name != user_in.full_name:
                user.full_name = user_in.full_name
                changed = True
            if user_in.auth_provider and user.auth_provider != user_in.auth_provider:
                user.auth_provider = user_in.auth_provider
                changed = True
            if changed:
                self.db.commit()
                self.db.refresh(user)
        return user

    def create_guest(self) -> User:
        guest_uid = f"guest-{uuid.uuid4()}"
        guest = User(
            firebase_uid=guest_uid,
            is_guest=True,
            full_name="Guest User",
        )
        self.db.add(guest)
        self.db.commit()
        self.db.refresh(guest)
        return guest

    def _merge_guest_records_into_user(self, guest_user: User, target_user: User) -> None:
        """Transfers guest-owned saved places, recents, journeys, and history safely to target_user."""
        existing_places = (
            self.db.query(SavedLocation).filter(SavedLocation.user_id == target_user.id).all()
        )
        existing_place_names = {(p.name or "").strip().lower() for p in existing_places}

        guest_places = (
            self.db.query(SavedLocation).filter(SavedLocation.user_id == guest_user.id).all()
        )
        for place in guest_places:
            norm_name = (place.name or "").strip().lower()
            if norm_name and norm_name in existing_place_names:
                self.db.delete(place)
            else:
                place.user_id = target_user.id
                if norm_name:
                    existing_place_names.add(norm_name)

        existing_recents = (
            self.db.query(RecentDestination)
            .filter(RecentDestination.user_id == target_user.id)
            .all()
        )
        existing_recent_addrs = {(r.address or "").strip().lower() for r in existing_recents}
        guest_recents = (
            self.db.query(RecentDestination)
            .filter(RecentDestination.user_id == guest_user.id)
            .all()
        )
        for recent in guest_recents:
            norm_addr = (recent.address or "").strip().lower()
            if norm_addr and norm_addr in existing_recent_addrs:
                self.db.delete(recent)
            else:
                recent.user_id = target_user.id
                if norm_addr:
                    existing_recent_addrs.add(norm_addr)

        self.db.query(Journey).filter(Journey.user_id == guest_user.id).update(
            {Journey.user_id: target_user.id}, synchronize_session=False
        )
        self.db.query(SearchHistory).filter(SearchHistory.user_id == guest_user.id).update(
            {SearchHistory.user_id: target_user.id}, synchronize_session=False
        )

        guest_pref = (
            self.db.query(UserPreference).filter(UserPreference.user_id == guest_user.id).first()
        )
        if guest_pref:
            target_pref = (
                self.db.query(UserPreference)
                .filter(UserPreference.user_id == target_user.id)
                .first()
            )
            if target_pref:
                self.db.delete(guest_pref)
            else:
                guest_pref.user_id = target_user.id

        if guest_user.onboarding_completed and not target_user.onboarding_completed:
            target_user.onboarding_completed = True

    def upgrade_guest(
        self,
        old_guest_id: Optional[str],
        new_user_in: UserCreate,
        email_verified: bool = False,
    ) -> User:
        if not new_user_in.firebase_uid:
            raise BusRideException(message="Verified Firebase UID is required", status_code=401)

        normalized_email = _normalize_email(new_user_in.email)
        guest_user = None
        if old_guest_id:
            guest_user = (
                self.db.query(User)
                .filter(User.id == old_guest_id, User.is_guest == True)
                .first()
            )

        existing_user = self.get_user_by_firebase_uid(new_user_in.firebase_uid)

        # If guest row does not exist (e.g. offline/mock guest), sync the verified account seamlessly.
        if not guest_user:
            return self.sync_user(new_user_in, email_verified=email_verified)

        # If signing into an already-registered Firebase account from a guest session,
        # merge guest data safely into that account instead of failing or dropping records.
        if existing_user:
            if existing_user.id != guest_user.id:
                self._merge_guest_records_into_user(guest_user, existing_user)
                self.db.flush()
                self.db.delete(guest_user)
            if new_user_in.full_name and not existing_user.full_name:
                existing_user.full_name = new_user_in.full_name
            if new_user_in.auth_provider and not existing_user.auth_provider:
                existing_user.auth_provider = new_user_in.auth_provider
            existing_user.is_guest = False
            self.db.commit()
            self.db.refresh(existing_user)
            return existing_user

        email_owner = self.get_user_by_email(normalized_email)
        if email_owner and email_owner.id != guest_user.id:
            if _is_safe_legacy_dev_migration(email_owner, email_verified):
                migrated = self._migrate_legacy_user_to_firebase_uid(email_owner, new_user_in)
                self._merge_guest_records_into_user(guest_user, migrated)
                self.db.flush()
                self.db.delete(guest_user)
                self.db.commit()
                self.db.refresh(migrated)
                return migrated
            self._raise_email_conflict(email_verified)

        # Upgrade guest in-place to preserve their journey history & saved places
        guest_user.firebase_uid = new_user_in.firebase_uid
        if normalized_email:
            guest_user.email = normalized_email
        if new_user_in.full_name:
            guest_user.full_name = new_user_in.full_name
        guest_user.auth_provider = new_user_in.auth_provider
        guest_user.is_guest = False

        self.db.commit()
        self.db.refresh(guest_user)
        return guest_user

    def update_profile(self, user: User, update_data: UserUpdate) -> User:
        if update_data.full_name is not None:
            user.full_name = update_data.full_name
        if update_data.email is not None:
            normalized_email = _normalize_email(update_data.email)
            email_owner = self.get_user_by_email(normalized_email)
            if email_owner and email_owner.id != user.id:
                raise BusRideException(
                    message="Email address is already in use by another account.",
                    status_code=409,
                )
            user.email = normalized_email
        if update_data.onboarding_completed is not None:
            user.onboarding_completed = update_data.onboarding_completed
        self.db.commit()
        self.db.refresh(user)
        return user

    def delete_account(self, user: User):
        self.db.query(SearchHistory).filter(SearchHistory.user_id == user.id).delete(
            synchronize_session=False
        )
        self.db.delete(user)
        self.db.commit()

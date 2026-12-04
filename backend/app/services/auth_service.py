import uuid
from sqlalchemy.orm import Session
from app.models.user import User
from app.schemas.user import UserCreate, UserUpdate
from app.core.exceptions import BusRideException

class AuthService:
    def __init__(self, db: Session):
        self.db = db

    def get_user_by_firebase_uid(self, firebase_uid: str) -> User:
        return self.db.query(User).filter(User.firebase_uid == firebase_uid).first()

    def sync_user(self, user_in: UserCreate) -> User:
        user = self.get_user_by_firebase_uid(user_in.firebase_uid)
        if not user:
            user = User(
                firebase_uid=user_in.firebase_uid,
                email=user_in.email,
                full_name=user_in.full_name,
                is_guest=user_in.is_guest,
                auth_provider=user_in.auth_provider,
                onboarding_completed=False,
            )
            self.db.add(user)
            self.db.commit()
            self.db.refresh(user)
        else:
            # Update existing user if necessary (e.g., email or full_name changed)
            if user_in.email and user.email != user_in.email:
                user.email = user_in.email
            if user_in.full_name and user.full_name != user_in.full_name:
                user.full_name = user_in.full_name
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

    def upgrade_guest(self, old_guest_id: str, new_user_in: UserCreate) -> User:
        guest_user = self.db.query(User).filter(User.id == old_guest_id, User.is_guest == True).first()
        if not guest_user:
            raise BusRideException(message="Guest user not found", status_code=404)

        # Check if the new firebase_uid already exists
        existing_user = self.get_user_by_firebase_uid(new_user_in.firebase_uid)
        if existing_user:
            raise BusRideException(message="User already exists for this provider", status_code=400)

        # Upgrade guest in-place to preserve their journey history
        guest_user.firebase_uid = new_user_in.firebase_uid
        guest_user.email = new_user_in.email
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
            user.email = update_data.email
        if update_data.onboarding_completed is not None:
            user.onboarding_completed = update_data.onboarding_completed
        self.db.commit()
        self.db.refresh(user)
        return user

    def delete_account(self, user: User):
        # Soft delete could be implemented by changing a status field
        # Here we hard delete the user for GDPR/Privacy compliance per the PRD
        self.db.delete(user)
        self.db.commit()

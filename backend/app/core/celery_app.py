from celery import Celery
from app.core.config import settings

celery_app = Celery(
    "busride_worker",
    broker=settings.REDIS_URL,
    backend=settings.REDIS_URL
)

celery_app.conf.task_routes = {
    "app.tasks.learning_engine.*": "learning-queue",
    "app.tasks.analytics.*": "analytics-queue",
    "app.tasks.notifications.*": "notifications-queue",
}

celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="Africa/Lagos",
    enable_utc=True,
)

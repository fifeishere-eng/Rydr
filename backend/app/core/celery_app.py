import ssl
from celery import Celery
from kombu import Queue
from app.core.config import settings

CELERY_QUEUES = (
    Queue("celery"),
    Queue("learning-queue"),
    Queue("analytics-queue"),
    Queue("notifications-queue"),
)

celery_app = Celery(
    "busride_worker",
    broker=settings.REDIS_URL,
    backend=settings.REDIS_URL,
    include=["app.tasks"],
)

celery_app.conf.task_default_queue = "celery"
celery_app.conf.task_queues = CELERY_QUEUES
celery_app.conf.task_routes = {
    "app.tasks.learning_engine.*": {"queue": "learning-queue"},
    "app.tasks.analytics.*": {"queue": "analytics-queue"},
    "app.tasks.notifications.*": {"queue": "notifications-queue"},
}

_celery_conf = {
    "task_serializer": "json",
    "accept_content": ["json"],
    "result_serializer": "json",
    "timezone": "Africa/Lagos",
    "enable_utc": True,
    "broker_connection_retry_on_startup": True,
}

# Automatically configure TLS for external managed Redis services using rediss://
if settings.REDIS_URL.startswith("rediss://"):
    _ssl_opts = {"ssl_cert_reqs": ssl.CERT_REQUIRED}
    _celery_conf["broker_use_ssl"] = _ssl_opts
    _celery_conf["redis_backend_use_ssl"] = _ssl_opts

celery_app.conf.update(**_celery_conf)

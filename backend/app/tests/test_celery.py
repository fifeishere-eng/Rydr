from app.core.celery_app import celery_app


def test_celery_queues_and_task_discovery():
    celery_app.loader.import_default_modules()

    registered_queues = set(celery_app.amqp.queues.keys())
    assert {"celery", "learning-queue", "analytics-queue", "notifications-queue"}.issubset(
        registered_queues
    )

    assert "app.tasks.analytics.process_journey" in celery_app.tasks

    route_analytics = celery_app.amqp.router.route({}, "app.tasks.analytics.process_journey")
    assert route_analytics["queue"].name == "analytics-queue"

    route_learning = celery_app.amqp.router.route({}, "app.tasks.learning_engine.update_weights")
    assert route_learning["queue"].name == "learning-queue"

    route_notifications = celery_app.amqp.router.route({}, "app.tasks.notifications.send_alert")
    assert route_notifications["queue"].name == "notifications-queue"

    assert celery_app.conf.broker_connection_retry_on_startup is True

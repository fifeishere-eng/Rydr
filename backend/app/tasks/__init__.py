from app.core.celery_app import celery_app

@celery_app.task(name="app.tasks.analytics.process_journey")
def process_journey_analytics(journey_id: str):
    pass

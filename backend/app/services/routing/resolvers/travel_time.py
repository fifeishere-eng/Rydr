from datetime import datetime
from typing import Dict, Any, Optional
from app.services.routing.path_metrics import estimate_boarding_wait_minutes


class TravelTimeEstimate:
    def __init__(self, is_possible: bool, travel_minutes: float, wait_minutes: float):
        self.is_possible = is_possible
        self.travel_minutes = travel_minutes
        self.wait_minutes = wait_minutes
        self.total_minutes = travel_minutes + wait_minutes


class ServiceCalendarResolver:
    @staticmethod
    def is_service_active(calendar_id: Optional[str], current_time: datetime) -> bool:
        if not calendar_id or calendar_id == "daily":
            return True
        is_weekend = current_time.weekday() >= 5
        if calendar_id == "weekday" and is_weekend:
            return False
        if calendar_id == "weekend" and not is_weekend:
            return False
        return True


class OperatingHoursResolver:
    @staticmethod
    def is_operating(start_time: Optional[str], end_time: Optional[str], current_time: datetime) -> bool:
        if not start_time or not end_time:
            return True
        current_minutes = current_time.hour * 60 + current_time.minute
        try:
            start_parts = start_time.split(":")
            start_minutes = int(start_parts[0]) * 60 + int(start_parts[1])
            end_parts = end_time.split(":")
            end_minutes = int(end_parts[0]) * 60 + int(end_parts[1])

            if end_minutes < start_minutes:
                return current_minutes >= start_minutes or current_minutes <= end_minutes
            return start_minutes <= current_minutes <= end_minutes
        except (ValueError, IndexError):
            return True


class FrequencyResolver:
    @staticmethod
    def calculate_wait_time(frequency_minutes: Optional[int], current_time: datetime) -> float:
        if not frequency_minutes or frequency_minutes <= 0:
            return 0.0
        return float(min(float(frequency_minutes) / 2.0, 10.0))


class TravelTimeResolver:
    """Determines how long a traversal takes given service calendars, operating hours, and headways."""

    @classmethod
    def estimate(
        cls,
        edge_data: Dict[str, Any],
        arrival_time: datetime,
        is_boarding: bool = True,
        ignore_schedule: bool = False,
    ) -> TravelTimeEstimate:
        base_travel_minutes = float(edge_data.get("duration_minutes", 0.0))
        mode = str(edge_data.get("mode") or "bus").strip().lower()

        if mode == "walk":
            return TravelTimeEstimate(True, base_travel_minutes, 0.0)

        if not ignore_schedule:
            calendar_id = edge_data.get("calendar_id", "daily")
            if not ServiceCalendarResolver.is_service_active(calendar_id, arrival_time):
                return TravelTimeEstimate(False, 0.0, 0.0)

            op_start = edge_data.get("operating_hours_start") or None
            op_end = edge_data.get("operating_hours_end") or None
            if not OperatingHoursResolver.is_operating(op_start, op_end, arrival_time):
                return TravelTimeEstimate(False, 0.0, 0.0)

        wait_minutes = float(estimate_boarding_wait_minutes(edge_data)) if is_boarding else 0.0
        return TravelTimeEstimate(True, base_travel_minutes, wait_minutes)

class ETAEstimator:
    """
    Modelled average urban speeds in km/h for Lagos State transit modes.
    These are model assumptions until calibrated with verified telemetry.
    """
    SPEEDS = {
        "walk": 5.0,
        "bus": 15.0,
        "shuttle": 20.0,
        "danfo": 15.0,
        "brt": 25.0,
        "keke": 12.0,
        "ferry": 28.0,
    }

    @classmethod
    def estimate_minutes(cls, mode: str, distance_meters: float) -> int:
        speed_kmh = cls.SPEEDS.get((mode or "bus").lower(), 15.0)
        speed_mpm = (speed_kmh * 1000.0) / 60.0
        if speed_mpm <= 0:
            return 0
        minutes = int(round(distance_meters / speed_mpm))
        return max(1, minutes)


class FareEstimator:
    """
    Modelled baseline fare rates per km in Nigerian Naira (NGN).
    Always surfaced as `model_estimate` unless superseded by verified or provider-supplied fares.
    """
    RATES = {
        "bus": 20.0,
        "shuttle": 40.0,
        "danfo": 22.0,
        "brt": 30.0,
        "keke": 50.0,
        "ferry": 60.0,
        "walk": 0.0,
    }

    @classmethod
    def estimate_fare(cls, mode: str, distance_meters: float) -> float:
        mode_key = (mode or "bus").lower()
        rate = cls.RATES.get(mode_key, 20.0)
        if rate <= 0.0:
            return 0.0
        distance_km = distance_meters / 1000.0
        fare = distance_km * rate
        if fare > 0:
            fare = max(50.0, round(fare / 50.0) * 50.0)
        return float(fare)

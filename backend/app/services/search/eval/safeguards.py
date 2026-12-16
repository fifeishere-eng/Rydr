"""
Cost, rate-limit, session-token, credential, and non-persistence safeguards
for the isolated Google vs Mapbox location-provider evaluation suite.
"""
from __future__ import annotations

import os
import threading
import time
import uuid
from dataclasses import dataclass
from typing import Optional

from app.core.config import settings


def read_backend_google_api_key() -> Optional[str]:
    """
    Reads a restricted Google Maps Platform API key strictly from backend environment.
    Never accepts or writes frontend EXPO_PUBLIC_* variables, and never logs key contents.
    """
    raw = (
        os.environ.get("GOOGLE_EVAL_API_KEY")
        or os.environ.get("GOOGLE_MAPS_API_KEY")
        or settings.GOOGLE_MAPS_API_KEY
        or ""
    ).strip()
    if not raw or raw.startswith("<"):
        return None
    return raw


def read_backend_mapbox_token() -> Optional[str]:
    """
    Reads a restricted Mapbox access token strictly from backend environment.
    Never exposes credentials to the Expo frontend or logs token contents.
    """
    raw = (
        os.environ.get("MAPBOX_EVAL_ACCESS_TOKEN")
        or os.environ.get("MAPBOX_ACCESS_TOKEN")
        or ""
    ).strip()
    if not raw or raw.startswith("<"):
        return None
    return raw


def new_session_token() -> str:
    """Generates a fresh UUIDv4 session token for Google Places / Mapbox Search Box flows."""
    return str(uuid.uuid4())


@dataclass
class ProviderBudgetSnapshot:
    provider: str
    requests_used: int
    max_requests: int
    remaining: int


class ProviderBudgetGuard:
    """
    Hard per-provider request budget & minimum inter-request pacing guard.
    Prevents uncontrolled autocomplete or accidental cost runaway during evaluation runs.
    """

    def __init__(
        self,
        provider: str,
        *,
        max_requests: int = 160,
        min_interval_seconds: float = 0.25,
    ):
        self.provider = provider
        self.max_requests = max(0, int(max_requests))
        self.min_interval_seconds = max(0.0, float(min_interval_seconds))
        self._lock = threading.Lock()
        self._requests_used = 0
        self._last_request_ts = 0.0

    def has_capacity(self, count: int = 1) -> bool:
        """Checks whether `count` requests remain in budget without consuming quota."""
        with self._lock:
            return (self._requests_used + max(1, int(count))) <= self.max_requests

    def try_acquire(self, count: int = 1) -> bool:
        """
        Atomically checks budget and applies polite inter-request pacing before an HTTP call.
        Returns False without sleeping if budget would be exceeded.
        """
        needed = max(1, int(count))
        with self._lock:
            if self._requests_used + needed > self.max_requests:
                return False
            now = time.monotonic()
            if self.min_interval_seconds > 0 and self._last_request_ts > 0:
                elapsed = now - self._last_request_ts
                if elapsed < self.min_interval_seconds:
                    time.sleep(self.min_interval_seconds - elapsed)
            self._requests_used += needed
            self._last_request_ts = time.monotonic()
            return True

    def snapshot(self) -> ProviderBudgetSnapshot:
        with self._lock:
            return ProviderBudgetSnapshot(
                provider=self.provider,
                requests_used=self._requests_used,
                max_requests=self.max_requests,
                remaining=max(0, self.max_requests - self._requests_used),
            )


def sanitize_match_summary(
    provider: str,
    name: Optional[str],
    precision: Optional[str],
    *,
    allow_raw_provider_text: bool = False,
) -> Optional[str]:
    """
    Prevents permanent storage of restricted commercial provider (Google / Mapbox)
    raw place names/addresses in exported CSV/JSON files unless explicitly authorized.
    For Rydr's OSM baseline (ODbL), returning the matched label is permitted.
    """
    if not name:
        return None
    if provider == "rydr_baseline" or allow_raw_provider_text:
        return name
    # Non-persistent compliant summary: record only precision tier (not raw stored Google/Mapbox text)
    return f"[{provider} ephemeral {precision or 'match'} — raw text omitted per provider non-storage terms]"

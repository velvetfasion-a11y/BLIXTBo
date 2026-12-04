"""Geocode listing addresses that arrive without coordinates (GB-56).

Source: OpenStreetMap Nominatim (free, https://operations.osmfoundation.org/policies/nominatim/):
identifying User-Agent, at most one request per second, every answer cached in `geocode_cache`
(also "not found", for 30 days), no autocomplete and no bulk dumps. It only runs for the few rows
that come without coordinates (today none: Bostadsförmedlingen and HomeQ both deliver them), in a
background thread, never in a request. A hit must lie in the right kommun's neighbourhood
(within 60 km of its centre) or it is discarded: a wrong pin is worse than no pin.
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy.orm import Session

from blixtbo import geo
from blixtbo.models import GeocodeCache

NOMINATIM = "https://nominatim.openstreetmap.org/search"
USER_AGENT = "Blixtbo/1.0 (+https://blixtbo.se; support@blixtbo.se)"
MIN_GAP_SECONDS = 1.1
RETRY_AFTER = timedelta(days=30)
MAX_KM_FROM_KOMMUN = 60.0


def cache_key(address: str, city: str) -> str:
    return f"{' '.join(str(address or '').lower().split())}|{' '.join(str(city or '').lower().split())}"[:400]


def cached_point(db: Session, key: str) -> tuple[float, float] | None:
    row = db.get(GeocodeCache, key)
    if row and row.status == "ok" and row.lat is not None and row.lon is not None:
        return row.lat, row.lon
    return None


def needs_lookup(db: Session, key: str) -> bool:
    row = db.get(GeocodeCache, key)
    if row is None:
        return True
    if row.status == "ok":
        return False
    created = row.created_at if row.created_at.tzinfo else row.created_at.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) - created > RETRY_AFTER


def lookup(client: httpx.Client, address: str, city: str) -> tuple[float, float] | None:
    """One Nominatim request. None when nothing trustworthy was found."""
    kommun = geo.resolve_kommun(city)
    response = client.get(
        NOMINATIM,
        params={"street": address, "city": city, "country": "Sweden", "countrycodes": "se", "format": "jsonv2", "limit": 1},
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        timeout=10.0,
    )
    if response.status_code != 200:
        raise RuntimeError(f"nominatim {response.status_code}")
    rows = response.json()
    if not isinstance(rows, list) or not rows:
        return None
    try:
        lat, lon = float(rows[0]["lat"]), float(rows[0]["lon"])
    except (KeyError, TypeError, ValueError):
        return None
    if not geo.valid_point(lat, lon):
        return None
    if kommun and geo.haversine_km(lat, lon, kommun["lat"], kommun["lon"]) > MAX_KM_FROM_KOMMUN:
        return None
    return round(lat, 5), round(lon, 5)


def resolve_pending(db: Session, client: httpx.Client, wanted: list[tuple[str, str]], limit: int = 25, sleep=time.sleep) -> int:
    """Look up to `limit` uncached (address, city) pairs, one per second. Returns how many requests were made."""
    done = 0
    seen: set[str] = set()
    for address, city in wanted:
        key = cache_key(address, city)
        if not address or key in seen or not needs_lookup(db, key):
            continue
        seen.add(key)
        if done >= limit:
            break
        if done:
            sleep(MIN_GAP_SECONDS)
        try:
            point = lookup(client, address, city)
        except Exception:
            break  # network or rate limit: stop, try again next round, cache nothing
        done += 1
        row = db.get(GeocodeCache, key)
        if row is None:
            row = GeocodeCache(key=key)
            db.add(row)
        row.status = "ok" if point else "none"
        row.lat, row.lon = (point if point else (None, None))
        row.created_at = datetime.now(timezone.utc)
        db.commit()
    return done


_lock = threading.Lock()
_running = False


def start_background(session_factory, wanted: list[tuple[str, str]]) -> bool:
    """Start one daemon thread for the pending addresses. False if one already runs or there is nothing to do."""
    global _running
    if not wanted:
        return False
    with _lock:
        if _running:
            return False
        _running = True

    def work() -> None:
        global _running
        try:
            with session_factory() as db, httpx.Client(follow_redirects=False) as client:
                resolve_pending(db, client, wanted)
        except Exception:
            pass
        finally:
            with _lock:
                _running = False

    threading.Thread(target=work, name="geocode", daemon=True).start()
    return True

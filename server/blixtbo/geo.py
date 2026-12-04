"""Sweden-wide place data: the 290 kommuner, their centre and distances.

Data (blixtbo/data, built by scripts/build_geo_data.py):
- kommuner.json: official kommun code and name from SCB (open data), län, and a centre point
  from GeoNames (CC BY 4.0, geonames.org): the kommun seat, or the national capital for Stockholm.
- orter.tsv: locality names -> kommun, so a listing in "Ösmo" or "Spånga" lands in the right kommun.

A distance is only produced from real coordinates (from the source or from the geocode cache).
No coordinates, no distance: callers hide the line instead of guessing.
"""

from __future__ import annotations

import json
import math
import re
from functools import lru_cache
from pathlib import Path

DATA = Path(__file__).parent / "data"
EARTH_KM = 6371.0088
# Anything further than this from the kommun centre is a bad coordinate, not a commute.
MAX_PLAUSIBLE_KM = 250.0


def valid_point(lat, lon) -> bool:
    try:
        la, lo = float(lat), float(lon)
    except (TypeError, ValueError):
        return False
    return 55.0 <= la <= 69.5 and 10.0 <= lo <= 24.5


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = p2 - p1
    dlmb = math.radians(lon2 - lon1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * EARTH_KM * math.asin(min(1.0, math.sqrt(a)))


def _norm(name: str) -> str:
    text = str(name or "").strip().lower()
    text = re.sub(r"\s+(kommun|stad)$", "", text)
    return re.sub(r"\s+", " ", text)


@lru_cache(maxsize=1)
def kommuner() -> tuple[dict, ...]:
    return tuple(json.loads((DATA / "kommuner.json").read_text(encoding="utf8")))


@lru_cache(maxsize=1)
def _by_code() -> dict[str, dict]:
    return {item["code"]: item for item in kommuner()}


@lru_cache(maxsize=1)
def _by_name() -> dict[str, dict]:
    names = {_norm(item["name"]): item for item in kommuner()}
    # Genitive forms people and sources write: "Stockholms stad", "Göteborgs stad", "Stockholms kommun".
    for item in kommuner():
        names.setdefault(_norm(item["name"]) + "s", item)
    return names


@lru_cache(maxsize=1)
def _orter() -> dict[str, tuple[tuple[str, float, float, int], ...]]:
    found: dict[str, list[tuple[str, float, float, int]]] = {}
    for line in (DATA / "orter.tsv").read_text(encoding="utf8").splitlines():
        parts = line.split("\t")
        if len(parts) < 5:
            continue
        found.setdefault(_norm(parts[0]), []).append((parts[1], float(parts[2]), float(parts[3]), int(parts[4] or 0)))
    return {key: tuple(rows) for key, rows in found.items()}


def kommun_by_code(code: str) -> dict | None:
    return _by_code().get(str(code or ""))


def lan_list() -> list[dict]:
    seen: dict[str, str] = {}
    for item in kommuner():
        seen.setdefault(item["lan"], item["lanName"])
    return [{"code": code, "name": name} for code, name in sorted(seen.items())]


def resolve_kommun(*names: str, lat=None, lon=None) -> dict | None:
    """The kommun for the first name that identifies one. Names are tried in order
    (e.g. the source's kommun, its city, its stadsdel). Returns None when it cannot be told."""
    point = (float(lat), float(lon)) if valid_point(lat, lon) else None
    for raw in names:
        key = _norm(raw)
        if not key:
            continue
        hit = _by_name().get(key)
        if hit:
            return hit
    for raw in names:
        key = _norm(raw)
        candidates = _orter().get(key) if key else None
        if not candidates:
            continue
        codes = {row[0] for row in candidates}
        if len(codes) == 1:
            return kommun_by_code(next(iter(codes)))
        if point:
            nearest = min(candidates, key=lambda row: haversine_km(point[0], point[1], row[1], row[2]))
            if haversine_km(point[0], point[1], nearest[1], nearest[2]) <= 40:
                return kommun_by_code(nearest[0])
            continue
        # Several kommuner share the name and there is no point to choose by: only a clear winner counts.
        ranked = sorted(candidates, key=lambda row: -row[3])
        if ranked[0][3] >= 2000 and ranked[0][3] >= 5 * max(1, ranked[1][3]):
            return kommun_by_code(ranked[0][0])
    return None


def distance_to_centre(kommun: dict | None, lat, lon) -> float | None:
    """Kilometres, one decimal, from the listing to the centre of its own kommun. None if unknowable."""
    if not kommun or not valid_point(lat, lon):
        return None
    km = haversine_km(float(lat), float(lon), kommun["lat"], kommun["lon"])
    if km > MAX_PLAUSIBLE_KM:
        return None
    return round(km, 1)


# GB-62: Stockholm listings measure to T-Centralen (Stockholm Central), the point people mean by "centrum".
T_CENTRALEN = (59.33108, 18.05942)
T_CENTRALEN_NAME = "T-Centralen"
T_CENTRALEN_MAX_KM = 120.0


def distance_to_t_centralen(lat, lon) -> float | None:
    """Kilometres, one decimal, straight line to T-Centralen. None without real coordinates or far outside Stockholm."""
    if not valid_point(lat, lon):
        return None
    km = haversine_km(float(lat), float(lon), T_CENTRALEN[0], T_CENTRALEN[1])
    if km > T_CENTRALEN_MAX_KM:
        return None
    return round(km, 1)

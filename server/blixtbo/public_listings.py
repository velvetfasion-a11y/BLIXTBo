"""Public listing reads. Cached, filtered, and never an application."""

import re
import time

import httpx

from blixtbo import geo, listing_index
from blixtbo.adapters import bostadsformedlingen, homeq, qasa, sssb
from blixtbo.adapters.common import captcha, photo_urls
from blixtbo.config import settings

_cache: dict[str, tuple[float, list[dict]]] = {}
TTL_SECONDS = 600


def reset_cache() -> None:
    _cache.clear()


def _remember(key: str, rows: list[dict], now: float | None = None) -> list[dict]:
    _cache[key] = (now if now is not None else time.time(), rows)
    return rows


def _fresh(key: str, now: float | None = None) -> list[dict] | None:
    if key not in _cache:
        return None
    stamp, rows = _cache[key]
    if (now if now is not None else time.time()) - stamp > TTL_SECONDS:
        return None
    return rows


def _get(client: httpx.Client, url: str, *, method: str = "GET", json_body: dict | None = None) -> httpx.Response:
    if method == "POST":
        return client.post(url, json=json_body, headers={"Accept": "application/json"})
    return client.get(url, headers={"Accept": "application/json, text/html"})


def homeq_listings(client: httpx.Client, filters: dict) -> list[dict]:
    if not settings.homeq_public_listings:
        return []
    cached = _fresh("homeq")
    if cached is not None:
        return _filter(cached, filters)
    rows: list[dict] = []
    for amount in (homeq.SEARCH_AMOUNT, homeq.FALLBACK_AMOUNT):
        body = {**homeq.search_body(filters), "amount": amount}
        try:
            response = _get(client, homeq.API + homeq.SEARCH, method="POST", json_body=body)
        except Exception:
            return []
        if captcha(response.status_code, response.text) or response.status_code >= 400:
            return _remember("homeq", [])
        try:
            rows = homeq.parse_search(response.json())
        except Exception:
            rows = []
        if rows:
            break
    _remember("homeq", rows)
    return _filter(rows, filters)


def bf_listings(client: httpx.Client, filters: dict) -> list[dict]:
    cached = _fresh("bf")
    if cached is not None:
        return _filter(cached, filters)
    try:
        response = _get(client, bostadsformedlingen.ADS)
    except Exception:
        return []
    if captcha(response.status_code, response.text) or response.status_code >= 400:
        return _remember("bf", [])
    try:
        rows = bostadsformedlingen.parse_ads(response.json())
    except Exception:
        rows = []
    _remember("bf", rows)
    return _filter(rows, filters)


def qasa_listings(client: httpx.Client, filters: dict) -> list[dict]:
    """GB-62: Blixtbo never sends any automated request to Qasa, not even to read listings."""
    return []


def sssb_listings(client: httpx.Client, filters: dict, body: str | None = None) -> list[dict]:
    cached = _fresh("sssb")
    if cached is not None:
        return _filter(cached, filters)
    text = body
    if text is None:
        try:
            response = _get(client, sssb.LIST_URL)
        except Exception:
            return []
        if captcha(response.status_code, response.text) or response.status_code >= 400:
            return _remember("sssb", [])
        text = response.text
    try:
        rows = sssb.parse_widgets(text)
    except Exception:
        rows = []
    _remember("sssb", rows)
    return _filter(rows, filters)


# GB-62: the sources that really feed the public list. Qasa is never fetched (no automation toward Qasa).
FEED_SOURCES = ("bostadsformedlingen", "homeq", "sssb")


def collect(client: httpx.Client, filters: dict) -> list[dict]:
    rows = []
    rows.extend(homeq_listings(client, filters))
    rows.extend(bf_listings(client, filters))
    rows.extend(sssb_listings(client, filters))
    return rows


_index: tuple[tuple, listing_index.ListingIndex] | None = None


def reset_index() -> None:
    global _index
    _index = None


def snapshot_index(client: httpx.Client, session_factory=None) -> listing_index.ListingIndex:
    """The enriched, indexed listing snapshot. Rebuilt when a source cache was refreshed, otherwise reused.

    Rows that arrive without coordinates get a point from the geocode cache; the ones still missing are
    handed to the background geocoder (never in the request)."""
    global _index
    rows = collect(client, {})
    signature = (len(rows), tuple(sorted((key, stamp) for key, (stamp, _) in _cache.items())))
    if _index is not None and _index[0] == signature:
        return _index[1]
    points: dict[str, tuple[float, float]] = {}
    missing: list[tuple[str, str]] = []
    rows = [dict(row) for row in rows]  # the source caches stay untouched; details are merged into copies
    if session_factory is not None:
        from blixtbo import geocode, listing_details

        try:
            with session_factory() as db:
                pending = listing_details.merge(db, rows)
            if pending and settings.details_in_api:
                listing_details.start_background(session_factory, pending, on_done=reset_index)
        except Exception:
            pass
        try:
            with session_factory() as db:
                for row in rows:
                    if geo.valid_point(row.get("lat"), row.get("lon")) or not row.get("address"):
                        continue
                    key = geocode.cache_key(row.get("address"), row.get("city"))
                    point = geocode.cached_point(db, key)
                    if point:
                        points[row["id"]] = point
                    else:
                        missing.append((str(row.get("address")), str(row.get("city") or "")))
            if missing and settings.geocode_enabled:
                geocode.start_background(session_factory, missing)
        except Exception:
            pass
    listings = [to_listing(row, points.get(row["id"])) for row in rows]
    # GB-62: never a 0 kr or 0 m² card. A row whose rent or size the source does not give (even after the
    # detail lookup) is left out until it does.
    listings = dedupe_listings([item for item in listings if item["rent"] > 0 and item["sqm"] > 0])
    index = listing_index.ListingIndex(listings)
    _index = (signature, index)
    return index


def _address_key(item: dict) -> str:
    return re.sub(r"[^a-zåäö0-9]", "", str(item.get("address") or "").lower())


def _same_home(a: dict, b: dict) -> bool:
    """Same flat: same address and county, rooms, size and rent to the krona; a floor only counts when both give one."""
    if not _address_key(a) or _address_key(a) != _address_key(b) or a.get("lanCode") != b.get("lanCode"):
        return False
    if a.get("rooms") != b.get("rooms") or a.get("sqm") != b.get("sqm") or a.get("rent") != b.get("rent"):
        return False
    fa, fb = a.get("floor"), b.get("floor")
    if a.get("floorKnown") and b.get("floorKnown") and fa != fb:
        return False
    return True


def dedupe_listings(listings: list[dict]) -> list[dict]:
    """GB-64: a flat that HomeQ and Bostadsförmedlingen both list is shown once. The HomeQ card is kept (that is
    where Blixtbo can apply) and says it is also at Bostadsförmedlingen; one BF ad pairs with one HomeQ ad."""
    homeq = [item for item in listings if item.get("sourceId") == "homeq"]
    drop: set[str] = set()
    taken: set[str] = set()
    for ad in listings:
        if ad.get("sourceId") != "bostadsformedlingen":
            continue
        for other in homeq:
            if other["id"] in taken or not _same_home(ad, other):
                continue
            taken.add(other["id"])
            drop.add(ad["id"])
            also = list(other.get("alsoAt") or [])
            also.append({"sourceId": "bostadsformedlingen", "sourceName": SOURCE_NAMES["bostadsformedlingen"], "url": ad.get("url") or ""})
            other["alsoAt"] = also
            break
    return [item for item in listings if item["id"] not in drop]


def _filter(rows: list[dict], filters: dict) -> list[dict]:
    areas = [str(item).lower() for item in (filters.get("areas") or []) if str(item).strip()]
    max_rent = _int(filters.get("max_rent") or filters.get("maxRent") or 0)
    min_sqm = _int(filters.get("min_sqm") or filters.get("minSqm") or 0)
    min_floor = _int(filters.get("min_floor") or filters.get("minFloor") or 0)
    rooms = str(filters.get("rooms") or "any")
    kept = []
    for row in rows:
        if max_rent and row.get("rent") and int(row["rent"]) > max_rent:
            continue
        if min_sqm and int(row.get("sqm") or 0) < min_sqm:
            continue
        if min_floor and int(row.get("floor") or 0) < min_floor:
            continue
        if rooms not in ("", "any"):
            count = int(row.get("rooms") or 0)
            if rooms == "5+":
                if count < 5:
                    continue
            elif count != _int(rooms):
                continue
        if areas:
            blob = f"{row.get('area', '')} {row.get('city', '')} {row.get('address', '')}".lower()
            if not any(area in blob for area in areas):
                continue
        kept.append(row)
    return kept


def _int(value) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0


SOURCE_NAMES = {
    "bostadsformedlingen": "Bostadsförmedlingen",
    "homeq": "HomeQ",
    "qasa": "Qasa",
    "sssb": "SSSB",
}


# GB-64: values no real home has are shown as unknown, never as facts.
MAX_ROOMS = 15
MIN_SQM_PER_ROOM = 8
MIN_FLOOR = -2
MAX_FLOOR = 40
MIN_SQM = 8
MAX_SQM = 600


def plausible(row: dict) -> dict:
    """A copy of `row` where rooms, floor and size that cannot be right are removed (unknown)."""
    row = dict(row)
    sqm = _num(row.get("sqm"))
    rooms = _num(row.get("rooms"))
    if sqm and not (MIN_SQM <= sqm <= MAX_SQM):
        row["sqm"] = 0
        sqm = 0
    if rooms and (rooms > MAX_ROOMS or (rooms > 1 and sqm and sqm / rooms < MIN_SQM_PER_ROOM)):
        row["rooms"] = 0
    if row.get("floor") is not None:
        floor = _num(row.get("floor"))
        if not (MIN_FLOOR <= floor <= MAX_FLOOR):
            row["floor"] = None
    return row


def _num(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def to_listing(row: dict, point: tuple[float, float] | None = None) -> dict:
    row = plausible(row)
    source_id = str(row.get("source_id") or "")
    source_name = str(row.get("landlord") or SOURCE_NAMES.get(source_id) or "")
    floor_known = "floor" in row and row.get("floor") is not None
    features = []
    for item in row.get("features") or []:
        text = str(item).strip()
        if text and text not in features:
            features.append(text)
    housing = str(row.get("housing_type") or "").strip()
    if housing and housing not in features:
        features.insert(0, housing)
    lat, lon = (row.get("lat"), row.get("lon")) if geo.valid_point(row.get("lat"), row.get("lon")) else (point or (None, None))
    queue_type = str(row.get("queue_type") or "")
    listing = {
        "id": row["id"],
        "address": row.get("address") or "Bostad",
        "area": row.get("area") or "",
        "city": row.get("city") or "",
        "rent": int(row.get("rent") or 0),
        "sqm": int(row.get("sqm") or 0),
        "rooms": int(row.get("rooms") or 0),
        "floor": int(row.get("floor") or 0) if floor_known else 0,
        "rentMax": int(row.get("rent_max") or 0),
        "sqmMax": int(row.get("sqm_max") or 0),
        "manualApply": bool(row.get("manual_apply")),
        "publishedEstimated": bool(row.get("published_estimated")),
        "floorKnown": floor_known,
        "floors": int(row["floors"]) if row.get("floors") else 0,
        "moveIn": str(row.get("move_in") or row.get("moveIn") or "").strip(),
        "sourceId": source_id,
        "sourceName": source_name,
        "title": row.get("address") or "Bostad",
        "description": str(row.get("description") or "").strip(),
        "near": row.get("area") or row.get("city") or "",
        "features": features,
        "url": row.get("url") or "",
        "externalId": row.get("object_ad_id") or row.get("lagenhet_id") or row.get("refid") or row.get("qasa_id") or "",
        "objectAdId": row.get("object_ad_id") or "",
        "lagenhetId": row.get("lagenhet_id") or "",
        "annonsId": row.get("annons_id") or "",
        "refid": row.get("refid") or "",
        "qasaId": row.get("qasa_id") or "",
        "bindingApply": bool(row.get("binding")),
        "messageApply": bool(row.get("message")),
        "active": True,
        "photos": photo_urls(row.get("photos"), row.get("image"), row.get("image_url")),
        "publishedAt": str(row.get("published_at") or row.get("publishedAt") or "").strip(),
        "deadlineAt": str(row.get("deadline_at") or row.get("deadlineAt") or "").strip() or None,
        "queueName": str(row.get("queue") or row.get("queue_name") or "").strip(),
        "lat": lat,
        "lon": lon,
        "municipality": str(row.get("municipality") or ""),
        "special": [str(x) for x in row.get("special") or []],
        "amenities": [str(x) for x in row.get("amenities") or []],
        "contract": str(row.get("contract") or ""),
        "queueType": queue_type,
        "queueLabel": listing_index.QUEUE_LABELS.get(queue_type, ""),
    }
    return listing_index.enrich(listing)

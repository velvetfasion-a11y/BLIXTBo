"""Server-side filter, sort and facets for the whole listing snapshot (GB-56).

The snapshot (Bostadsförmedlingen, HomeQ, ... as cached by public_listings) is enriched once with
kommun, län, distance to the kommun centre and the normalised flags, then indexed:
inverted sets per län, kommun, area, source, queue type, contract, special housing and amenity, and
sorted value arrays for rent and area (bisect for ranges). A query intersects the index hits and checks
the rest on the survivors. Sorting and facets are computed here, never in the browser.
"""

from __future__ import annotations

import bisect
import math
import re
import time
from dataclasses import dataclass, field

from blixtbo import geo

RENT_UI_CAP = 20000  # the rent slider's top stop means "no limit"
HARD_LIMIT = 5000

SORTS = ("relevans", "nyast", "hyra_asc", "hyra_desc", "hyra_kvm", "yta_desc", "centrum", "narmast_mig", "deadline", "inflyttning")

QUEUE_LABELS = {
    "kopoang": "Köpoäng",
    "kotid": "Kötid (bostadskö)",
    "forst_till_kvarn": "Först till kvarn",
    "lotteri": "Lotteri",
    "snabben": "Bostadssnabben",
}
SPECIAL_LABELS = {
    "student": "Studentbostad",
    "youth": "Ungdomsbostad",
    "senior": "Seniorbostad",
    "short": "Korttidskontrakt",
}
AMENITY_LABELS = {
    "balcony": "Balkong",
    "elevator": "Hiss",
    "newbuild": "Nyproduktion",
    "accessible": "Rullstolsanpassad",
    "dishwasher": "Diskmaskin",
    "washer": "Tvättmaskin",
    "pets": "Husdjur tillåtet",
    "furnished": "Möblerat",
    "parking": "Parkering",
}
CONTRACT_LABELS = {"tillsvidare": "Tillsvidare", "korttid": "Korttid"}


def _clean_list(values) -> list[str]:
    found: list[str] = []
    for value in values:
        for part in str(value).split(","):
            part = part.strip()
            if part and part not in found:
                found.append(part)
    return found


def _num(value, default=0.0) -> float:
    try:
        number = float(str(value).replace(",", "."))
    except (TypeError, ValueError):
        return default
    return number if math.isfinite(number) else default


@dataclass
class Query:
    lan: list[str] = field(default_factory=list)
    kommun: list[str] = field(default_factory=list)
    areas: list[str] = field(default_factory=list)
    text: str = ""
    max_rent: int = 0
    rooms_min: float = 0
    rooms_max: float = 0
    sqm_min: int = 0
    sqm_max: int = 0
    min_floor: int = 0
    exclude_ground: bool = False
    floor_unknown: bool = False
    move_in_by: str = ""
    contract: list[str] = field(default_factory=list)
    hidden_sources: list[str] = field(default_factory=list)
    sources: list[str] = field(default_factory=list)
    queue: list[str] = field(default_factory=list)
    special_hide: list[str] = field(default_factory=list)
    special_only: list[str] = field(default_factory=list)
    amenities: list[str] = field(default_factory=list)
    max_distance_km: float = 0
    sort: str = "relevans"
    near: tuple[float, float] | None = None
    # GB-64: the person's own län. With sort "relevans" its ads come first, the rest of the country follows,
    # so a paged feed starts at home and still reaches every ad.
    home_lan: str = ""

    @classmethod
    def from_params(cls, params) -> "Query":
        """Build from a Starlette QueryParams (repeated or comma separated lists)."""

        def many(name: str) -> list[str]:
            return _clean_list(params.getlist(name))

        def one(name: str) -> str:
            return str(params.get(name) or "").strip()

        max_rent = int(_num(one("max_rent")))
        rooms_min, rooms_max = _num(one("rooms_min")), _num(one("rooms_max"))
        legacy = one("rooms")
        if not rooms_min and not rooms_max and legacy not in ("", "any"):
            if legacy == "5+":
                rooms_min = 5
            else:
                rooms_min = rooms_max = _num(legacy)
        sqm_min = int(_num(one("sqm_min") or one("min_sqm")))
        sort = one("sort") or "relevans"
        near = None
        if one("near_lat") and one("near_lon") and geo.valid_point(one("near_lat"), one("near_lon")):
            near = (_num(one("near_lat")), _num(one("near_lon")))
        return cls(
            lan=many("lan"),
            kommun=many("kommun"),
            areas=many("areas"),
            text=one("q")[:80],
            max_rent=0 if max_rent >= RENT_UI_CAP else max(0, max_rent),
            rooms_min=max(0.0, rooms_min),
            rooms_max=max(0.0, rooms_max),
            sqm_min=max(0, sqm_min),
            sqm_max=max(0, int(_num(one("sqm_max")))),
            min_floor=max(0, int(_num(one("min_floor")))),
            exclude_ground=one("exclude_ground") in ("1", "true"),
            floor_unknown=one("floor_unknown") in ("1", "true"),
            move_in_by=one("move_in_by")[:10] or one("move_in")[:10],
            contract=many("contract"),
            hidden_sources=many("hidden_sources"),
            sources=many("sources"),
            queue=many("queue"),
            special_hide=many("special_hide"),
            special_only=many("special_only"),
            amenities=many("amenities"),
            max_distance_km=max(0.0, _num(one("max_distance_km"))),
            sort=sort if sort in SORTS else "relevans",
            near=near,
            home_lan=re.sub(r"[^0-9]", "", one("home_lan"))[:2],
        )


def enrich(listing: dict) -> dict:
    """Add kommun, län and the distance to the kommun centre to a listing dict (to_listing output)."""
    kommun = geo.resolve_kommun(listing.get("municipality") or "", listing.get("city") or "", listing.get("area") or "", lat=listing.get("lat"), lon=listing.get("lon"))
    lat, lon = listing.get("lat"), listing.get("lon")
    # GB-62: in the Stockholm region the distance is to T-Centralen; elsewhere to the kommun's own centre.
    t_centralen = geo.distance_to_t_centralen(lat, lon)
    in_stockholm = (kommun["lan"] == "01") if kommun else (t_centralen is not None and t_centralen <= 60)
    if not in_stockholm:
        t_centralen = None
    distance = t_centralen if t_centralen is not None else geo.distance_to_centre(kommun, lat, lon)
    listing["kommun"] = kommun["name"] if kommun else ""
    listing["kommunCode"] = kommun["code"] if kommun else ""
    listing["lan"] = kommun["lanName"] if kommun else ""
    listing["lanCode"] = kommun["lan"] if kommun else ""
    if t_centralen is not None:
        listing["centreName"] = geo.T_CENTRALEN_NAME
    else:
        listing["centreName"] = kommun["centre"] if kommun and distance is not None else ""
    listing["distanceKm"] = distance
    listing["distanceTCentralenKm"] = t_centralen
    return listing


def _stamp(value) -> str:
    return str(value or "").strip()[:19]


def _rent_per_sqm(item: dict) -> float | None:
    if item.get("rent") and item.get("sqm"):
        return item["rent"] / item["sqm"]
    return None


def _relevance(item: dict, now: float) -> float:
    """Fresh, near the centre and complete first. 0..1."""
    published = _stamp(item.get("publishedAt"))
    freshness = 0.35
    if published:
        try:
            moment = time.mktime(time.strptime(published[:10], "%Y-%m-%d"))
            freshness = max(0.0, 1.0 - max(0.0, now - moment) / (7 * 86400))
        except ValueError:
            pass
    distance = item.get("distanceKm")
    closeness = 1.0 / (1.0 + distance / 10.0) if distance is not None else 0.3
    complete = sum(1 for ok in (item.get("rent"), item.get("sqm"), item.get("floorKnown"), item.get("photos")) if ok) / 4
    return 0.5 * freshness + 0.3 * closeness + 0.2 * complete


class ListingIndex:
    def __init__(self, listings: list[dict]):
        self.items = listings
        self.n = len(listings)
        self.by_lan: dict[str, set[int]] = {}
        self.by_kommun: dict[str, set[int]] = {}
        self.by_area: dict[str, set[int]] = {}
        self.by_source: dict[str, set[int]] = {}
        self.by_queue: dict[str, set[int]] = {}
        self.by_contract: dict[str, set[int]] = {}
        self.by_special: dict[str, set[int]] = {}
        self.by_amenity: dict[str, set[int]] = {}
        rents: list[tuple[float, int]] = []
        sqms: list[tuple[float, int]] = []
        for i, item in enumerate(listings):
            self._add(self.by_lan, item.get("lanCode"), i)
            self._add(self.by_kommun, item.get("kommunCode"), i)
            for name in {item.get("area"), item.get("city"), item.get("kommun")}:
                self._add(self.by_area, str(name or "").strip().lower(), i)
            self._add(self.by_source, item.get("sourceId"), i)
            self._add(self.by_queue, item.get("queueType"), i)
            self._add(self.by_contract, item.get("contract"), i)
            for flag in item.get("special") or []:
                self._add(self.by_special, flag, i)
            for flag in item.get("amenities") or []:
                self._add(self.by_amenity, flag, i)
            if item.get("rent"):
                rents.append((item["rent"], i))
            if item.get("sqm"):
                sqms.append((item["sqm"], i))
        rents.sort()
        sqms.sort()
        self._rent_vals = [v for v, _ in rents]
        self._rent_ids = [i for _, i in rents]
        self._sqm_vals = [v for v, _ in sqms]
        self._sqm_ids = [i for _, i in sqms]

    @staticmethod
    def _add(table: dict[str, set[int]], key, i: int) -> None:
        key = str(key or "").strip()
        if key:
            table.setdefault(key, set()).add(i)

    # ---------------------------------------------------------------- search
    def _candidates(self, q: Query) -> set[int]:
        ids = set(range(self.n))
        if q.lan or q.kommun or q.areas:
            union: set[int] = set()
            for code in q.lan:
                union |= self.by_lan.get(code, set())
            for code in q.kommun:
                union |= self.by_kommun.get(code, set())
            for name in q.areas:
                union |= self.by_area.get(name.strip().lower(), set())
            ids &= union
        if q.sources:
            ids &= set().union(*(self.by_source.get(s, set()) for s in q.sources))
        for hidden in q.hidden_sources:
            ids -= self.by_source.get(hidden, set())
        if q.queue:
            ids &= set().union(*(self.by_queue.get(s, set()) for s in q.queue))
        if q.contract:
            ids &= set().union(*(self.by_contract.get(s, set()) for s in q.contract))
        for flag in q.special_hide:
            ids -= self.by_special.get(flag, set())
        if q.special_only:
            ids &= set().union(*(self.by_special.get(s, set()) for s in q.special_only))
        for flag in q.amenities:
            ids &= self.by_amenity.get(flag, set())
        if q.max_rent:
            cut = bisect.bisect_right(self._rent_vals, q.max_rent)
            unknown = {i for i in range(self.n) if not self.items[i].get("rent")}
            ids &= set(self._rent_ids[:cut]) | unknown
        if q.sqm_min:
            cut = bisect.bisect_left(self._sqm_vals, q.sqm_min)
            ids &= set(self._sqm_ids[cut:])
        if q.sqm_max:
            cut = bisect.bisect_right(self._sqm_vals, q.sqm_max)
            ids &= set(self._sqm_ids[:cut])
        return ids

    def _passes(self, item: dict, q: Query) -> bool:
        if q.rooms_min and (item.get("rooms") or 0) < q.rooms_min:
            return False
        if q.rooms_max and (item.get("rooms") or 0) > q.rooms_max:
            return False
        floor_min = max(q.min_floor, 1 if q.exclude_ground else 0)
        if floor_min:
            if item.get("floorKnown"):
                if item.get("floor", 0) < floor_min:
                    return False
            elif not q.floor_unknown:
                return False
        if q.move_in_by and item.get("moveIn") and str(item["moveIn"])[:10] > q.move_in_by:
            return False
        if q.max_distance_km:
            distance = item.get("distanceKm")
            if distance is None or distance > q.max_distance_km:
                return False
        if q.text:
            blob = " ".join(str(item.get(key) or "") for key in ("address", "area", "city", "kommun", "lan", "sourceName")).lower()
            if not all(token in blob for token in q.text.lower().split()):
                return False
        return True

    def search(self, q: Query, limit: int | None = None, offset: int = 0) -> tuple[list[dict], int]:
        hits = [self.items[i] for i in sorted(self._candidates(q)) if self._passes(self.items[i], q)]
        total = len(hits)
        out = self._sorted(hits, q)
        if q.near:
            out = [dict(item, distanceMeKm=self._near(item, q.near)) for item in out]
        start = max(0, offset)
        end = start + min(limit, HARD_LIMIT) if limit is not None else start + HARD_LIMIT
        return out[start:end], total

    def count(self, q: Query) -> int:
        return sum(1 for i in self._candidates(q) if self._passes(self.items[i], q))

    @staticmethod
    def _near(item: dict, near: tuple[float, float]) -> float | None:
        if not geo.valid_point(item.get("lat"), item.get("lon")):
            return None
        return round(geo.haversine_km(near[0], near[1], item["lat"], item["lon"]), 1)

    def _sorted(self, hits: list[dict], q: Query) -> list[dict]:
        now = time.time()
        tie = lambda item: str(item.get("id"))  # noqa: E731

        def last(value, desc=False):
            """Known values first; unknown last. Returns a sortable pair."""
            if value is None or value == "":
                return (1, 0)
            return (0, -value if desc and isinstance(value, (int, float)) else value)

        def id_number(item) -> int:
            digits = "".join(ch for ch in str(item.get("id")) if ch.isdigit())
            return int(digits) if digits else 0

        if q.sort == "nyast":
            known = sorted((h for h in hits if _stamp(h.get("publishedAt"))), key=lambda h: (_stamp(h["publishedAt"]), tie(h)), reverse=True)
            rest = sorted((h for h in hits if not _stamp(h.get("publishedAt"))), key=id_number, reverse=True)
            return known + rest
        if q.sort == "hyra_asc":
            return sorted(hits, key=lambda h: (last(h.get("rent") or None), tie(h)))
        if q.sort == "hyra_desc":
            return sorted(hits, key=lambda h: (last(h.get("rent") or None, desc=True), tie(h)))
        if q.sort == "hyra_kvm":
            return sorted(hits, key=lambda h: (last(_rent_per_sqm(h)), tie(h)))
        if q.sort == "yta_desc":
            return sorted(hits, key=lambda h: (last(h.get("sqm") or None, desc=True), tie(h)))
        if q.sort == "centrum":
            return sorted(hits, key=lambda h: (last(h.get("distanceKm")), tie(h)))
        if q.sort == "narmast_mig" and q.near:
            return sorted(hits, key=lambda h: (last(self._near(h, q.near)), tie(h)))
        if q.sort == "deadline":
            today = time.strftime("%Y-%m-%d", time.localtime(now))
            upcoming = [h for h in hits if _stamp(h.get("deadlineAt"))[:10] >= today and _stamp(h.get("deadlineAt"))]
            taken = {id(h) for h in upcoming}
            others = [h for h in hits if id(h) not in taken]
            return sorted(upcoming, key=lambda h: (_stamp(h["deadlineAt"]), tie(h))) + sorted(others, key=tie)
        if q.sort == "inflyttning":
            return sorted(hits, key=lambda h: (last(str(h.get("moveIn") or "")[:10] or None), tie(h)))
        home = q.home_lan
        return sorted(hits, key=lambda h: (0 if (home and h.get("lanCode") == home) else 1, -_relevance(h, now), tie(h)))

    # ---------------------------------------------------------------- facets
    def facets(self) -> dict:
        """What the filters can offer, from the data actually present. Anything with zero listings is absent."""
        items = self.items

        def counted(table: dict[str, set[int]]) -> dict[str, int]:
            return {key: len(ids) for key, ids in table.items() if ids}

        def listed(table, labels):
            return [{"id": key, "label": labels.get(key, key), "count": count} for key, count in sorted(counted(table).items(), key=lambda kv: -kv[1])]

        kommuner = []
        for code, ids in self.by_kommun.items():
            info = geo.kommun_by_code(code)
            if info:
                kommuner.append({"code": code, "name": info["name"], "lanCode": info["lan"], "count": len(ids)})
        kommuner.sort(key=lambda row: (-row["count"], row["name"]))
        lan = []
        for code, ids in self.by_lan.items():
            name = next((row["name"] for row in geo.lan_list() if row["code"] == code), code)
            lan.append({"code": code, "name": name, "count": len(ids)})
        lan.sort(key=lambda row: (-row["count"], row["name"]))
        area_counts: dict[str, int] = {}
        for item in items:
            if item.get("area"):
                area_counts[item["area"]] = area_counts.get(item["area"], 0) + 1
        areas = [{"name": name, "count": count} for name, count in sorted(area_counts.items(), key=lambda kv: (-kv[1], kv[0]))]
        sources = []
        for sid, ids in self.by_source.items():
            name = next((item.get("sourceName") for i in ids for item in [items[i]] if item.get("sourceName")), sid)
            sources.append({"id": sid, "name": name, "count": len(ids)})
        sources.sort(key=lambda row: -row["count"])

        def span(values):
            values = [v for v in values if v]
            return {"min": min(values), "max": max(values), "count": len(values)} if values else None

        floors = [item["floor"] for item in items if item.get("floorKnown")]
        move_ins = sorted({str(item["moveIn"])[:10] for item in items if item.get("moveIn")})
        distances = [item["distanceKm"] for item in items if item.get("distanceKm") is not None]
        amenity_present = listed(self.by_amenity, AMENITY_LABELS)
        no_data = [AMENITY_LABELS[key] for key in AMENITY_LABELS if key not in self.by_amenity]
        no_queue = [QUEUE_LABELS[key] for key in QUEUE_LABELS if key not in self.by_queue]
        return {
            "total": self.n,
            "lan": lan,
            "kommuner": kommuner,
            "areas": areas,
            "sources": sources,
            "queueTypes": listed(self.by_queue, QUEUE_LABELS),
            "special": listed(self.by_special, SPECIAL_LABELS),
            "amenities": amenity_present,
            "contract": listed(self.by_contract, CONTRACT_LABELS),
            "ranges": {
                "rent": span([item.get("rent") for item in items]),
                "sqm": span([item.get("sqm") for item in items]),
                "rooms": span([item.get("rooms") for item in items]),
                "floor": {"min": min(floors), "max": max(floors), "known": len(floors), "unknown": self.n - len(floors)} if floors else None,
                "moveIn": {"min": move_ins[0], "max": move_ins[-1], "count": sum(1 for item in items if item.get("moveIn"))} if move_ins else None,
                "distanceKm": {"min": min(distances), "max": max(distances), "count": len(distances)} if distances else None,
                "deadline": sum(1 for item in items if item.get("deadlineAt")),
            },
            "hasDistance": bool(distances),
            "hasCoordinates": any(geo.valid_point(item.get("lat"), item.get("lon")) for item in items),
            "noData": {"amenities": no_data, "queueTypes": no_queue},
        }

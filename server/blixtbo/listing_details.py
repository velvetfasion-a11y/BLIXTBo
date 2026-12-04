"""GB-62: details the listing feeds leave out, looked up once per ad and cached in Postgres.

HomeQ's search answer has no floor and no publish date. Its public object page data
(GET api.homeq.se/api/v1/object/{id}, the same call homeq.se makes for an ad page) has both.
New-build projects (GET /api/v1/projects/{id}) give the real rent and size range.

- Never in a request: a daemon thread fetches at most BATCH ads per run, one every GAP seconds,
  newest ids first, and stops on the first network error or 429/5xx (tried again next round).
- Every ad also gets `first_seen_at` the first time Blixtbo sees it. That date stands in for the
  publish date until (or if never) HomeQ's own date is known, so "Nyast" never puts an unknown date first.
- Nothing personal is stored: only public ad facts keyed by source and ad id.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import DateTime, Integer, String
from sqlalchemy.orm import Mapped, Session, mapped_column

from blixtbo.models import Base, utcnow

log = logging.getLogger(__name__)


def _insert_for(db: Session):
    if db.get_bind().dialect.name == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    else:
        from sqlalchemy.dialects.sqlite import insert
    return insert

# HomeQ answers 429 after ~60 calls a minute (checked 3 Dec 2026): stay under it, and wait out a 429.
GAP_SECONDS = 1.1
BACKOFF_SECONDS = 65
MAX_BACKOFFS = 3
BATCH = 10000
REFRESH_EVERY = 200
RETRY_AFTER = timedelta(days=2)
USER_AGENT = "Blixtbo/1.0 (+https://blixtbo.se; support@blixtbo.se)"


class ListingDetail(Base):
    __tablename__ = "listing_details"

    key: Mapped[str] = mapped_column(String(80), primary_key=True)  # e.g. homeq:260271, homeq-project:1278
    status: Mapped[str] = mapped_column(String(8), default="new")  # new = only first seen, ok = fetched, none = fetch said 404
    floor: Mapped[int | None] = mapped_column(Integer)
    published_at: Mapped[str | None] = mapped_column(String(10))
    rent: Mapped[int | None] = mapped_column(Integer)
    rent_max: Mapped[int | None] = mapped_column(Integer)
    sqm: Mapped[int | None] = mapped_column(Integer)
    sqm_max: Mapped[int | None] = mapped_column(Integer)
    first_seen_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


def key_for(row: dict) -> str | None:
    if row.get("source_id") != "homeq":
        if not row.get("id"):
            return None
        key = f"{row.get('source_id')}:{row.get('id')}"
        if len(key) > 80:  # SSSB ids are long hex refs; the column holds 80
            key = f"{row.get('source_id')}:#" + hashlib.sha1(str(row["id"]).encode()).hexdigest()
        return key[:80]
    if row.get("project_id"):
        return f"homeq-project:{row['project_id']}"
    if row.get("object_ad_id"):
        return f"homeq:{row['object_ad_id']}"
    return None


def _fetchable(key: str) -> bool:
    return key.startswith("homeq:") or key.startswith("homeq-project:")


def _aware(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def merge(db: Session, rows: list[dict], now: datetime | None = None) -> list[str]:
    """Fill floor / published_at / rent / size from the cache into `rows` (in place).

    Records first_seen_at for ads not seen before. Returns the keys that still need a fetch, newest first."""
    now = now or datetime.now(timezone.utc)
    keys = {key_for(row): row for row in rows}
    keys.pop(None, None)
    known: dict[str, ListingDetail] = {}
    wanted = list(keys)
    for start in range(0, len(wanted), 500):
        chunk = wanted[start:start + 500]
        for detail in db.query(ListingDetail).filter(ListingDetail.key.in_(chunk)).all():
            known[detail.key] = detail
    fresh = [key for key in keys if key not in known]
    if fresh:
        # ON CONFLICT DO NOTHING: the background fetch (or another request) may have written the same key
        # a moment ago. One clash must not roll back every new first-seen date.
        insert = _insert_for(db)
        try:
            for start in range(0, len(fresh), 1000):
                values = [{"key": key, "status": "new", "first_seen_at": now} for key in fresh[start:start + 1000]]
                db.execute(insert(ListingDetail).values(values).on_conflict_do_nothing(index_elements=["key"]))
            db.commit()
        except Exception:
            db.rollback()
            log.warning("listing_details_insert_failed", exc_info=True)
    for key in fresh:
        known[key] = ListingDetail(key=key, status="new", first_seen_at=now)
    for key, row in keys.items():
        apply_detail(row, known[key])
    todo = []
    for key, detail in known.items():
        if not _fetchable(key):
            continue
        if detail.status == "ok":
            continue
        fetched = _aware(detail.fetched_at)
        if detail.status == "none" and fetched and now - fetched < RETRY_AFTER:
            continue
        todo.append(key)
    todo.sort(key=lambda k: int(k.split(":")[1]) if k.split(":")[1].isdigit() else 0, reverse=True)
    return todo


def apply_detail(row: dict, detail: ListingDetail) -> None:
    if detail.status == "ok":
        if detail.floor is not None and row.get("floor") is None:
            row["floor"] = detail.floor
        if detail.published_at and not row.get("published_at"):
            row["published_at"] = detail.published_at
        if detail.rent and not row.get("rent"):
            row["rent"] = detail.rent
        if detail.rent_max and not row.get("rent_max") and detail.rent_max > int(row.get("rent") or 0):
            row["rent_max"] = detail.rent_max
        if detail.sqm and not row.get("sqm"):
            row["sqm"] = detail.sqm
        if detail.sqm_max and not row.get("sqm_max") and detail.sqm_max > int(row.get("sqm") or 0):
            row["sqm_max"] = detail.sqm_max
    # First-seen date only once the source itself has had its say (fetched without a date, or an ad
    # the source cannot tell us more about). An ad still waiting for its fetch keeps no date rather than "today".
    settled = detail.status in ("ok", "none") or not _fetchable(detail.key)
    if not row.get("published_at") and settled:
        seen = _aware(detail.first_seen_at)
        if seen is not None:
            # A first-seen date, not the landlord's. Marked so the app can say so.
            row["published_at"] = _local_day(seen)
            row["published_estimated"] = True


def _local_day(value: datetime) -> str:
    try:
        from zoneinfo import ZoneInfo

        return value.astimezone(ZoneInfo("Europe/Stockholm")).strftime("%Y-%m-%d")
    except Exception:
        return value.astimezone(timezone(timedelta(hours=1))).strftime("%Y-%m-%d")


def fetch_one(client: httpx.Client, key: str) -> dict | None:
    """One public request. {} = gone (404). None = try later (network, 429, 5xx)."""
    from blixtbo.adapters import homeq

    kind, ident = key.split(":", 1)
    path = homeq.PROJECT.format(project_id=ident) if kind == "homeq-project" else homeq.OBJECT.format(object_id=ident)
    response = client.get(homeq.API + path, headers={"Accept": "application/json", "User-Agent": USER_AGENT}, timeout=10.0)
    if response.status_code == 404:
        return {}
    if response.status_code != 200:
        return None
    data = response.json()
    return homeq.parse_project(data) if kind == "homeq-project" else homeq.parse_object(data)


def resolve_pending(db: Session, client: httpx.Client, keys: list[str], limit: int = BATCH, sleep=time.sleep, progress=None) -> int:
    done = 0
    backoffs = 0
    for key in keys[:limit]:
        if done:
            sleep(GAP_SECONDS)
        found = None
        while True:
            try:
                found = fetch_one(client, key)
            except (httpx.TransportError, ValueError):
                found = None
            except Exception:
                found = {}  # an answer we cannot read: treat like "no extra facts", try again in RETRY_AFTER
            if found is not None:
                backoffs = 0
                break
            backoffs += 1
            if backoffs > MAX_BACKOFFS:
                break
            sleep(BACKOFF_SECONDS)
        if found is None:
            break
        done += 1
        detail = db.get(ListingDetail, key)
        if detail is None:
            detail = ListingDetail(key=key)
            db.add(detail)
        detail.status = "ok" if found else "none"
        detail.floor = found.get("floor")
        detail.published_at = found.get("published_at")
        detail.rent = found.get("rent")
        detail.rent_max = found.get("rent_max")
        detail.sqm = found.get("sqm")
        detail.sqm_max = found.get("sqm_max")
        detail.fetched_at = datetime.now(timezone.utc)
        if done % 25 == 0:
            db.commit()
        if progress is not None and done % REFRESH_EVERY == 0:
            try:
                progress()
            except Exception:
                pass
    db.commit()
    return done


_lock = threading.Lock()
_running = False


def start_background(session_factory, keys: list[str], on_done=None) -> bool:
    """One daemon thread at a time. `on_done` runs after a batch so the index picks up the new facts."""
    global _running
    if not keys:
        return False
    with _lock:
        if _running:
            return False
        _running = True

    def work() -> None:
        global _running
        fetched = 0
        try:
            with session_factory() as db, httpx.Client(follow_redirects=False) as client:
                fetched = resolve_pending(db, client, keys, progress=on_done)
        except Exception:
            pass
        finally:
            with _lock:
                _running = False
            if fetched and on_done is not None:
                try:
                    on_done()
                except Exception:
                    pass

    threading.Thread(target=work, name="listing-details", daemon=True).start()
    return True

"""GB-64: background work that must not depend on anyone opening the site, run inside the worker process.

- Listing details: HomeQ's floor, publish date and project ranges are looked up one ad at a time (listing_details),
  about one call per 1.1 s, newest first. Round after round until nothing is left.
- Heartbeat: one log line every few minutes so a stopped worker or a stalled lookup is visible in `docker logs`.

Everything logs counts only. No addresses, no names, no secrets.
"""

from __future__ import annotations

import logging
import threading
import time
from datetime import datetime, timezone

import httpx
from sqlalchemy import func

from blixtbo import listing_details, public_listings
from blixtbo.config import settings
from blixtbo.db import SessionLocal

log = logging.getLogger("blixtbo.maintenance")

ROUND_PAUSE = 600  # seconds between rounds when everything is fetched
RETRY_PAUSE = 120  # seconds after a round that stopped early (429, network)
HEARTBEAT_EVERY = 300

state = {
    "started": time.time(),
    "last_tick": 0.0,
    "backfill_round_at": 0.0,
    "backfill_last_fetched": 0,
    "backfill_rounds": 0,
    "backfill_error": "",
}


def details_counts(db) -> dict[str, int]:
    rows = db.query(listing_details.ListingDetail.status, func.count()).group_by(listing_details.ListingDetail.status).all()
    return {status: int(count) for status, count in rows}


def backfill_round(session_factory=SessionLocal, client_factory=None, sleep=time.sleep) -> int:
    """One pass: read the public feeds, record new ads, fetch what is missing. Returns the number fetched."""
    client = client_factory() if client_factory else httpx.Client(timeout=20.0, follow_redirects=False)
    try:
        public_listings.reset_cache()
        rows = public_listings.collect(client, {})
        with session_factory() as db:
            pending = listing_details.merge(db, [dict(row) for row in rows])
        if not pending:
            log.info("details: nothing to fetch (%d ads in the feeds)", len(rows))
            return 0
        log.info("details: round starts, %d ads in the feeds, %d to fetch", len(rows), len(pending))
        fetched_total = {"n": 0}

        def progress() -> None:
            fetched_total["n"] += listing_details.REFRESH_EVERY
            log.info("details: %d fetched this round", fetched_total["n"])

        with session_factory() as db, httpx.Client(follow_redirects=False) as fetch_client:
            fetched = listing_details.resolve_pending(db, fetch_client, pending, sleep=sleep, progress=progress)
        left = max(0, len(pending) - fetched)
        log.info("details: round done, fetched %d, %d left%s", fetched, left, " (stopped early, will retry)" if left else "")
        return fetched
    finally:
        client.close()


def backfill_loop(stop: threading.Event | None = None) -> None:
    while stop is None or not stop.is_set():
        pause = ROUND_PAUSE
        try:
            fetched = backfill_round()
            state["backfill_last_fetched"] = fetched
            state["backfill_rounds"] += 1
            state["backfill_round_at"] = time.time()
            state["backfill_error"] = ""
            with SessionLocal() as db:
                if details_counts(db).get("new", 0) > 0:
                    pause = RETRY_PAUSE if fetched == 0 else 15
        except Exception as caught:  # never stop the loop
            state["backfill_error"] = type(caught).__name__
            log.warning("details: round failed: %s", type(caught).__name__)
            pause = RETRY_PAUSE
        (stop.wait(pause) if stop is not None else time.sleep(pause))


def heartbeat_line(db) -> str:
    counts = details_counts(db)
    from blixtbo.models import Job

    queued = db.query(func.count()).select_from(Job).filter(Job.status == "queued").scalar() or 0
    waiting = db.query(func.count()).select_from(Job).filter(Job.status == "waiting_user").scalar() or 0
    now = time.time()
    tick_age = int(now - state["last_tick"]) if state["last_tick"] else -1
    return (
        f"heartbeat up={int(now - state['started'])}s tick_age={tick_age}s jobs_queued={queued} jobs_waiting_user={waiting} "
        f"details_ok={counts.get('ok', 0)} details_new={counts.get('new', 0)} details_none={counts.get('none', 0)} "
        f"backfill_rounds={state['backfill_rounds']} backfill_error={state['backfill_error'] or '-'}"
    )


def heartbeat_loop(stop: threading.Event | None = None) -> None:
    while stop is None or not stop.is_set():
        try:
            with SessionLocal() as db:
                log.info(heartbeat_line(db))
        except Exception as caught:
            log.warning("heartbeat failed: %s", type(caught).__name__)
        (stop.wait(HEARTBEAT_EVERY) if stop is not None else time.sleep(HEARTBEAT_EVERY))


def start() -> list[threading.Thread]:
    threads = [threading.Thread(target=heartbeat_loop, name="heartbeat", daemon=True)]
    if settings.homeq_public_listings:
        threads.append(threading.Thread(target=backfill_loop, name="details-backfill", daemon=True))
    for thread in threads:
        thread.start()
    return threads

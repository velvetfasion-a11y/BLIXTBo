"""Worker loop. This is the only process that should have WORKER_KEK."""

import logging
import time
from datetime import datetime, timedelta, timezone

from blixtbo.db import init_db, session
from blixtbo.jobs import queue_due_renewals, run_job
from blixtbo.keepalive import host_wait, queue_due_keepalives
from blixtbo.models import Job


def run_tick(db, now: datetime | None = None) -> int:
    """Queue due work, then run jobs whose run_at has arrived. At most one keep-alive per host at a time."""
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    queue_due_renewals(db)
    queue_due_keepalives(db, now=now)
    try:
        from blixtbo.bostadsbot import queue_due_bot_reminders

        queue_due_bot_reminders(db, now=now)
    except Exception:  # a reminder problem must never stop keep-alive or applications
        db.rollback()
    jobs = (
        db.query(Job)
        .filter(Job.status == "queued", Job.run_at <= now)
        .order_by(Job.run_at.asc())
        .limit(20)
        .all()
    )
    ran = 0
    for job in jobs:
        if job.kind == "keepalive":
            wait = host_wait(job.source_id)
            if wait > 0:
                job.run_at = now + timedelta(seconds=wait)
                continue
        run_job(db, job)
        ran += 1
    db.commit()
    return ran


# Steps a person just started in the app and is watching. They run within seconds, not on the minute tick.
INTERACTIVE = ("store_session", "store_live_session", "create_account", "store_credentials", "verify_email")


def run_session_checks(db) -> int:
    """Pasted sessions, account creation, typed passwords and email codes run right away."""
    jobs = db.query(Job).filter(Job.status == "queued", Job.kind.in_(INTERACTIVE)).order_by(Job.run_at.asc()).limit(5).all()
    for job in jobs:
        run_job(db, job)
        db.commit()  # each result is visible to the app as soon as it is known
    db.commit()
    return len(jobs)


def session_tick() -> int:
    db = session()
    try:
        return run_session_checks(db)
    finally:
        db.close()


def tick() -> int:
    db = session()
    try:
        return run_tick(db)
    finally:
        db.close()


log = logging.getLogger("blixtbo.scheduler")


def main() -> None:
    from blixtbo import maintenance

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)
    init_db()
    log.info("worker started")
    maintenance.start()
    last_full = 0.0
    while True:
        try:
            if time.monotonic() - last_full >= 60:
                ran = tick()
                last_full = time.monotonic()
                if ran:
                    log.info("tick ran %d job(s)", ran)
            else:
                session_tick()
            maintenance.state["last_tick"] = time.time()
        except Exception as caught:  # a failing tick is logged and tried again, never a silent stop
            log.error("tick failed: %s", type(caught).__name__)
            last_full = time.monotonic()
        time.sleep(2)


if __name__ == "__main__":
    main()

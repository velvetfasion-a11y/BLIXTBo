"""Undo of a swipe-yes (GB-55): a queued application can be taken back, a sent one never is."""

import json
import os
import uuid

os.environ["WORKER_KEK"] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
os.environ["DATABASE_URL"] = "sqlite://"

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from blixtbo.jobs import run_job
from blixtbo.main import applications_sent, cancel_apply
from blixtbo.models import Base, Job, User

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)


def _setup(status="queued", listing="L1"):
    db = Session()
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="email", name="Anna")
    db.add(user)
    db.commit()
    job = Job(user_id=user.id, source_id="homeq", kind="apply", status=status, payload=json.dumps({"listing_id": listing, "source_id": "homeq"}))
    db.add(job)
    db.commit()
    return db, user, job


def test_a_queued_application_is_cancelled_and_does_not_count():
    db, user, job = _setup("queued")
    assert applications_sent(db, user.id) == 1
    assert cancel_apply("L1", user, db) == {"cancelled": True, "state": "cancelled", "listing_id": "L1"}
    db.refresh(job)
    assert job.status == "cancelled"
    assert applications_sent(db, user.id) == 0
    assert cancel_apply("L1", user, db)["cancelled"] is True


def test_a_sent_application_is_not_touched():
    db, user, job = _setup("done")
    assert cancel_apply("L1", user, db) == {"cancelled": False, "state": "sent", "listing_id": "L1"}
    db.refresh(job)
    assert job.status == "done"
    assert applications_sent(db, user.id) == 1


def test_unknown_listing_and_other_users_jobs_are_left_alone():
    db, user, job = _setup("queued")
    assert cancel_apply("other", user, db)["state"] == "none"
    stranger = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="email", name="Bo")
    db.add(stranger)
    db.commit()
    assert cancel_apply("L1", stranger, db)["state"] == "none"
    db.refresh(job)
    assert job.status == "queued"


def test_the_worker_skips_a_job_that_was_cancelled_after_it_was_loaded():
    db, user, job = _setup("queued")
    stale = db.get(Job, job.id)
    other = Session()
    other.query(Job).filter(Job.id == job.id).update({"status": "cancelled"})
    other.commit()
    run_job(db, stale)
    assert stale.status == "cancelled"

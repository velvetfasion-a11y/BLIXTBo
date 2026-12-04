"""GB-64: home county first, implausible values, SSSB fresh refid, dedupe, worker backfill + heartbeat, status mail."""

import json
import os
import uuid

os.environ["WORKER_KEK"] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
os.environ["DATABASE_URL"] = "sqlite://"

import httpx
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.datastructures import QueryParams

from blixtbo import jobs, listing_details, listing_index, maintenance, public_listings
from blixtbo.adapters import sssb
from blixtbo.config import settings
from blixtbo.models import AuditLog, Base, Job, Notice, User
from blixtbo.steps import StepResult

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)


def _row(i, **extra):
    row = {
        "id": f"x-{i}", "source_id": "homeq", "address": f"Gata {i}", "city": "Stockholm", "area": "", "rent": 8000,
        "sqm": 40, "rooms": 2, "floor": 2, "lat": 59.3326, "lon": 18.0649, "published_at": "2026-11-26",
        "queue_type": "kotid", "contract": "tillsvidare",
    }
    row.update(extra)
    return row


# A1 --------------------------------------------------------------------------------------------------

def test_home_county_comes_first_and_nothing_is_dropped():
    rows = [
        _row(1, city="Göteborg", lat=57.7089, lon=11.9746),
        _row(2, city="Stockholm"),
        _row(3, city="Göteborg", lat=57.71, lon=11.97),
        _row(4, city="Stockholm"),
    ]
    index = listing_index.ListingIndex([public_listings.to_listing(r) for r in rows])
    q = listing_index.Query.from_params(QueryParams("home_lan=01"))
    assert q.home_lan == "01"
    items, total = index.search(q, limit=2)
    assert total == 4  # the filter never hides the rest
    assert {item["lanCode"] for item in items} == {"01"}
    page2, _ = index.search(q, limit=2, offset=2)
    assert {item["lanCode"] for item in page2} == {"14"}
    assert listing_index.Query.from_params(QueryParams("home_lan=ab;--")).home_lan == ""


# A4 --------------------------------------------------------------------------------------------------

def test_implausible_values_are_unknown():
    got = public_listings.to_listing(_row(1, rooms=99, floor=99))
    assert got["rooms"] == 0 and got["floorKnown"] is False
    assert public_listings.to_listing(_row(2, floor=-24))["floorKnown"] is False
    assert public_listings.to_listing(_row(3, rooms=6, sqm=20))["rooms"] == 0  # 3 m² a room
    ok = public_listings.to_listing(_row(4, rooms=3, sqm=75, floor=-1))
    assert ok["rooms"] == 3 and ok["floor"] == -1 and ok["floorKnown"] is True
    assert public_listings.plausible(_row(5, sqm=5000))["sqm"] == 0


# A6 --------------------------------------------------------------------------------------------------

def _sssb_with(monkeypatch, rows):
    monkeypatch.setattr(sssb, "request", lambda *a, **k: httpx.Response(200, text="<html>list</html>"))
    monkeypatch.setattr(sssb, "parse_widgets", lambda text: rows)


def test_sssb_looks_up_the_current_refid_by_flat_number(monkeypatch):
    _sssb_with(monkeypatch, [{"id": "sssb-3419-3606-007", "refid": "NEW"}])
    payload = {"listing_id": "sssb-3419-3606-007", "refid": "OLD"}
    assert sssb._fresh_refid(None, payload, None) == ("NEW", True)


def test_sssb_flat_gone_sends_nothing(monkeypatch):
    _sssb_with(monkeypatch, [{"id": "sssb-other", "refid": "X"}])
    result = sssb._interest(None, {"listing_id": "sssb-3419-3606-007", "refid": "OLD", "listing_url": "https://x/y"}, None)
    assert result.ok is False and result.error == "listing_gone" and result.pause is False


def test_sssb_unreadable_list_falls_back_to_the_stored_refid(monkeypatch):
    monkeypatch.setattr(sssb, "request", lambda *a, **k: httpx.Response(503, text="no"))
    assert sssb._fresh_refid(None, {"listing_id": "sssb-1-2-3"}, None) == ("", False)


# B3 --------------------------------------------------------------------------------------------------

def test_a_flat_in_both_homeq_and_bf_is_shown_once():
    def card(i, source, **extra):
        return public_listings.to_listing(_row(i, source_id=source, address="Storgatan 1", **extra))

    homeq_card = card(1, "homeq")
    bf_same = card(2, "bostadsformedlingen")
    bf_other = card(3, "bostadsformedlingen", sqm=55)  # another flat in the same house
    out = public_listings.dedupe_listings([homeq_card, bf_same, bf_other])
    assert [item["id"] for item in out] == ["x-1", "x-3"]
    assert out[0]["alsoAt"][0]["sourceName"] == "Bostadsförmedlingen"


def test_one_bf_ad_pairs_with_one_homeq_ad_only():
    cards = [public_listings.to_listing(_row(i, source_id="homeq", address="A 1")) for i in (1, 2)]
    cards.append(public_listings.to_listing(_row(3, source_id="bostadsformedlingen", address="A 1")))
    out = public_listings.dedupe_listings(cards)
    assert len(out) == 2


# A2 / B5 ---------------------------------------------------------------------------------------------

def test_heartbeat_line_reports_the_worker_state():
    db = Session()
    db.add(listing_details.ListingDetail(key="homeq-1", status="ok"))
    db.add(listing_details.ListingDetail(key="homeq-2", status="new"))
    db.add(Job(user_id="u", source_id="homeq", kind="apply", status="waiting_user"))
    db.commit()
    line = maintenance.heartbeat_line(db)
    assert "details_ok=1" in line and "details_new=1" in line and "jobs_waiting_user=1" in line and "tick_age=" in line


def test_backfill_round_runs_without_any_user_traffic(monkeypatch):
    rows = [{"id": "homeq-77", "source_id": "homeq", "address": "A 1", "city": "Stockholm"}]
    monkeypatch.setattr(public_listings, "collect", lambda client, filters: rows)
    seen = {}

    def fake_resolve(db, client, pending, sleep=None, progress=None):
        seen["pending"] = len(pending)
        return len(pending)

    monkeypatch.setattr(listing_details, "resolve_pending", fake_resolve)
    monkeypatch.setattr(listing_details, "merge", lambda db, rows: list(rows))
    assert maintenance.backfill_round(session_factory=Session) == 1
    assert seen["pending"] == 1


def test_the_api_no_longer_runs_the_detail_thread_by_default():
    assert settings.details_in_api is False


# B2 --------------------------------------------------------------------------------------------------

def _user(db, **extra):
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="email", name="Anna", **extra)
    db.add(user)
    db.commit()
    return user


def _apply(db, user, status="queued"):
    job = Job(user_id=user.id, source_id="homeq", kind="apply", status=status, payload=json.dumps({"listing_id": "L1", "source_id": "homeq"}))
    db.add(job)
    db.commit()
    return job


def test_status_mail_goes_to_the_user_once_and_respects_the_setting(monkeypatch):
    sent = []
    monkeypatch.setattr(jobs.mailer, "send", lambda to, subject, body, html=None: sent.append((to, subject, body)) or True)
    db = Session()
    user = _user(db)
    job = _apply(db, user)
    jobs._finish(db, user, job, None, StepResult(ok=True))
    db.commit()
    assert len(sent) == 1 and sent[0][0] == user.email and "Inställningar" in sent[0][2]
    jobs._mail_status(db, user, job, "t", "b")  # same job and outcome: not again
    assert len(sent) == 1
    assert db.query(AuditLog).filter(AuditLog.action == "status_mail").count() >= 1

    quiet = _user(db, mail_reminders=False)
    job2 = _apply(db, quiet)
    jobs._finish(db, quiet, job2, None, StepResult(ok=True))
    assert len(sent) == 1  # they turned reminders off
    assert db.query(Notice).filter(Notice.user_id == quiet.id).count() == 1  # the in-app notice stays


def test_a_mail_error_never_breaks_the_job(monkeypatch):
    def boom(*a, **k):
        raise RuntimeError("smtp down")

    monkeypatch.setattr(jobs.mailer, "send", boom)
    db = Session()
    user = _user(db)
    job = _apply(db, user)
    jobs._finish(db, user, job, None, StepResult(ok=True))
    assert job.status == "done"

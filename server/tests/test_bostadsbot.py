"""GB-59bot Bostadsboten: queue tracker, reminders, drafts, connected-account hooks, chat. No outbound network."""

import base64
import os
from datetime import date, datetime, timedelta, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

os.environ.setdefault("DATABASE_URL", "sqlite://")
os.environ.setdefault("DATA_BACKEND", "postgres")

from blixtbo import bostadsbot, mailer
from blixtbo.bostadsbot_models import BotConnectedAccount, BotDraft, BotQueue
from blixtbo.bostadsbot_sites import POLICIES, auto_apply_enabled, public_policies
from blixtbo.config import settings
from blixtbo.main import app, get_db
from blixtbo.models import Base, LandlordLogin, Notice, User

_PATH = "/tmp/blixtbo-bostadsbot-test.db"
if os.path.exists(_PATH):
    os.remove(_PATH)
engine = create_engine(f"sqlite:///{_PATH}", connect_args={"check_same_thread": False})
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)


def setup_module():
    settings.firebase_project_id = "blixtbo-test"
    settings.data_backend = "postgres"
    settings.openai_api_key = ""


def teardown_function():
    app.dependency_overrides.clear()
    bostadsbot._RATE.clear()
    os.environ.pop("BOSTADSBOT_AUTO_APPLY_SITES", None)


def _client(monkeypatch, db):
    from fastapi.testclient import TestClient

    def override():
        yield db

    def verify(token):
        uid, _, email = token.partition("|")
        return {"uid": uid, "email": email, "name": "Test", "sub": uid}

    app.dependency_overrides[get_db] = override
    monkeypatch.setattr("blixtbo.firebase_app.verify_id_token", verify)
    return TestClient(app)


def _auth(uid="bot-a", email="bot-a@example.com"):
    return {"Authorization": f"Bearer {uid}|{email}"}


def test_requires_login(monkeypatch):
    client = _client(monkeypatch, Session())
    assert client.get("/bot/overview").status_code == 401
    assert client.post("/bot/chat", json={"message": "hej"}).status_code == 401


def test_queue_crud_and_own_data_only(monkeypatch):
    db = Session()
    client = _client(monkeypatch, db)
    soon = (date.today() + timedelta(days=5)).isoformat()
    created = client.post(
        "/bot/queues",
        json={"sourceId": "sssb", "name": "SSSB", "url": "https://minasidor.sssb.se/login/", "points": 120, "renewBy": soon},
        headers=_auth(),
    )
    assert created.status_code == 200, created.text
    body = created.json()
    assert body["name"] == "SSSB" and body["points"] == 120
    assert body["next"]["kind"] == "renew" and body["state"] == "urgent"
    other = client.put(f"/bot/queues/{body['id']}", json={"points": 1}, headers=_auth("bot-b", "bot-b@example.com"))
    assert other.status_code == 404
    updated = client.put(f"/bot/queues/{body['id']}", json={"points": 130}, headers=_auth())
    assert updated.json()["points"] == 130
    overview = client.get("/bot/overview", headers=_auth()).json()
    assert [q["id"] for q in overview["queues"]] == [body["id"]]
    assert overview["reminders"][0]["id"] == body["id"]
    assert overview["autoApplySites"] == []
    assert client.get("/bot/overview", headers=_auth("bot-b", "bot-b@example.com")).json()["queues"] == []
    assert client.delete(f"/bot/queues/{body['id']}", headers=_auth()).json() == {"ok": True}


def test_queue_validation(monkeypatch):
    client = _client(monkeypatch, Session())
    assert client.post("/bot/queues", json={"name": "x"}, headers=_auth()).status_code == 400
    assert client.post("/bot/queues", json={"name": "Kö", "url": "http://evil"}, headers=_auth()).status_code == 400
    assert client.post("/bot/queues", json={"name": "Kö", "renewBy": "imorgon"}, headers=_auth()).status_code == 400


def test_never_accepts_a_password(monkeypatch):
    client = _client(monkeypatch, Session())
    for body in ({"name": "HomeQ", "password": "hemligt1"}, {"name": "HomeQ", "extra": {"lösenord": "x"}}, {"name": "X", "bankid": "1"}):
        response = client.post("/bot/queues", json=body, headers=_auth())
        assert response.status_code == 400
        assert "lösenord" in response.json()["detail"]
    grant = client.post("/bot/connected-accounts/homeq", json={"username": "a", "password": "b"}, headers=_auth())
    assert grant.status_code == 400


def test_reminders_once_per_step_and_mail(monkeypatch):
    db = Session()
    user = User(email="rem@example.com", auth_method="email", firebase_uid="rem")
    db.add(user)
    db.commit()
    today = bostadsbot.today_se()
    queue = BotQueue(user_id=user.id, name="Bostadsförmedlingen", source_id="bostadsformedlingen", queue_days=800, fee_due=today + timedelta(days=6))
    far = BotQueue(user_id=user.id, name="Långt bort", renew_by=today + timedelta(days=90))
    off = BotQueue(user_id=user.id, name="Avstängd", renew_by=today + timedelta(days=1), reminders=False)
    db.add_all([queue, far, off])
    db.commit()
    sent = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, body: sent.append((to, subject, body)) or True)
    assert bostadsbot.queue_due_bot_reminders(db) == 1
    assert bostadsbot.queue_due_bot_reminders(db) == 0  # same step: no repeat
    notices = db.query(Notice).filter_by(user_id=user.id).all()
    assert len(notices) == 1 and "betala köavgiften" in notices[0].title
    assert "800 ködagar" in notices[0].body
    assert sent and sent[0][0] == "rem@example.com" and "lösenord" in sent[0][2]
    later = datetime.now(timezone.utc) + timedelta(days=5)
    assert bostadsbot.queue_due_bot_reminders(db, now=later) == 1  # 1-day step
    assert db.query(Notice).filter_by(user_id=user.id).count() == 2


def test_reminders_skip_deleted_users(monkeypatch):
    db = Session()
    user = User(email="gone@example.com", auth_method="deleted", firebase_uid="gone")
    db.add(user)
    db.commit()
    db.add(BotQueue(user_id=user.id, name="Kö", renew_by=bostadsbot.today_se()))
    db.commit()
    sent = []
    monkeypatch.setattr(mailer, "send", lambda to, subject, body: sent.append(to) or True)
    bostadsbot.queue_due_bot_reminders(db)
    assert "gone@example.com" not in sent
    assert db.query(Notice).filter_by(user_id=user.id).count() == 0


def test_drafts_are_never_sent(monkeypatch):
    db = Session()
    client = _client(monkeypatch, db)
    saved = client.post(
        "/bot/drafts",
        json={"listingId": "homeq-1", "sourceId": "homeq", "address": "Testgatan 1", "url": "https://www.homeq.se/x", "message": "Hej! Jag vill gärna söka."},
        headers=_auth(),
    )
    assert saved.status_code == 200 and saved.json()["status"] == "draft"
    again = client.post("/bot/drafts", json={"listingId": "homeq-1", "message": "Hej igen, ny text här."}, headers=_auth())
    assert again.json()["id"] == saved.json()["id"]
    done = client.put(f"/bot/drafts/{saved.json()['id']}", json={"status": "sent_by_user"}, headers=_auth())
    assert done.json()["status"] == "sent_by_user"
    assert client.put(f"/bot/drafts/{saved.json()['id']}", json={"status": "sent"}, headers=_auth()).status_code == 400
    from blixtbo.models import Job

    assert db.query(Job).count() == 0  # nothing queued for a landlord


def test_every_site_auto_apply_off(monkeypatch):
    assert all(not p["autoApply"] for p in public_policies())
    os.environ["BOSTADSBOT_AUTO_APPLY_SITES"] = "qasa,bostadsformedlingen,homeq,sssb"
    assert not auto_apply_enabled("qasa")
    assert not auto_apply_enabled("bostadsformedlingen")
    assert not auto_apply_enabled("homeq")  # not officially allowed, env alone is not enough
    assert POLICIES["qasa"].never and POLICIES["bostadsformedlingen"].never


def test_grant_refused_without_official_connect_and_revoke(monkeypatch):
    db = Session()
    client = _client(monkeypatch, db)
    assert client.post("/bot/connected-accounts/qasa", json={}, headers=_auth()).status_code == 409
    assert client.post("/bot/connected-accounts/homeq", json={}, headers=_auth()).status_code == 409
    accounts = client.get("/bot/connected-accounts", headers=_auth()).json()
    assert {a["id"] for a in accounts} >= {"homeq", "qasa", "bostadsformedlingen"}
    assert all(a["autoApply"] is False and a["granted"] is False for a in accounts)
    assert client.delete("/bot/connected-accounts/homeq", headers=_auth()).json() == {"ok": True}


def test_store_grant_seals_token(monkeypatch):
    from blixtbo.crypto import generate_seal_keypair, open_sealed

    public, private = generate_seal_keypair()
    monkeypatch.setattr(settings, "worker_seal_public", public)
    monkeypatch.setattr(settings, "worker_seal_private", private)
    db = Session()
    user = User(email="grant@example.com", auth_method="email", firebase_uid="grant")
    db.add(user)
    db.commit()
    row = bostadsbot.store_grant(db, user, "sssb", kind="oauth", token="tok-123")
    assert "tok-123" not in (row.sealed_token or "")
    assert open_sealed(row.sealed_token) == {"token": "tok-123"}
    assert row.auto_apply is False
    try:
        bostadsbot.store_grant(db, user, "qasa", kind="oauth", token="t")
        raise AssertionError("qasa must refuse")
    except bostadsbot.BotError as exc:
        assert exc.status == 409
    bostadsbot.revoke_grant(db, user, "sssb")
    db.refresh(row)
    assert row.sealed_token is None and row.revoked_at is not None


def test_chat_intents(monkeypatch):
    db = Session()
    client = _client(monkeypatch, db)

    def ask(**body):
        response = client.post("/bot/chat", json=body, headers=_auth("chat", "chat@example.com"))
        assert response.status_code == 200, response.text
        return response.json()

    assert ask(message="Vilka köer står jag i?")["intent"] == "queues"
    assert ask(message="Vilka köer saknar jag?")["intent"] == "missing"
    assert ask(message="visa nya lägenheter")["intent"] == "matches"
    change = ask(message="ändra maxhyra till 9000 kr och våning 2")
    assert change["intent"] == "search" and change["patch"] == {"maxRent": 9000, "minFloor": 2}
    assert ask(message="ser du mitt lösenord?")["intent"] == "password"
    qasa = ask(message="kan du skicka på qasa åt mig")
    assert qasa["intent"] == "qasa" and "aldrig" in qasa["reply"]
    assert ask(action="drafts")["intent"] == "drafts"
    unknown = ask(message="vad är meningen med livet")
    assert unknown["intent"] == "unknown" and "support" in unknown["buttons"]
    assert client.post("/bot/chat", json={"action": "hack"}, headers=_auth("chat", "chat@example.com")).status_code == 400


def test_chat_ai_fallback_only_when_configured(monkeypatch):
    db = Session()
    client = _client(monkeypatch, db)
    monkeypatch.setattr(settings, "openai_api_key", "test-key")
    monkeypatch.setattr("blixtbo.support.complete_chat", lambda history: {"content": "Svar från assistenten.", "tool": None})
    answer = client.post("/bot/chat", json={"message": "vad är meningen med livet"}, headers=_auth("ai", "ai@example.com")).json()
    assert answer["intent"] == "ai" and answer["reply"] == "Svar från assistenten."


def test_chat_rate_limit(monkeypatch):
    client = _client(monkeypatch, Session())
    codes = [client.post("/bot/chat", json={"action": "queues"}, headers=_auth("rl", "rl@example.com")).status_code for _ in range(32)]
    assert 429 in codes


def test_copy_rules():
    import inspect

    source = inspect.getsource(bostadsbot) + inspect.getsource(__import__("blixtbo.bostadsbot_sites", fromlist=["x"]))
    folded = source.casefold()
    assert "inkl. moms" not in folded
    assert "gratis svep" not in folded
    assert "hyr ut" not in folded and "vi säljer" not in folded


def test_purge_on_erasure():
    db = Session()
    user = User(email="purge@example.com", auth_method="email", firebase_uid="purge")
    db.add(user)
    db.commit()
    db.add_all([BotQueue(user_id=user.id, name="Kö"), BotDraft(user_id=user.id, listing_id="l", message="hej hej hej")])
    db.add(BotConnectedAccount(user_id=user.id, site_id="sssb", kind="oauth", sealed_token="x"))
    db.commit()
    bostadsbot.purge_bot(db, user.id)
    db.commit()
    for model in (BotQueue, BotDraft, BotConnectedAccount):
        assert db.query(model).filter_by(user_id=user.id).count() == 0

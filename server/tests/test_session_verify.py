"""A pasted Bostadsförmedlingen session is checked before anything is saved or activated (GB-47)."""

import json
import os
import uuid

os.environ["WORKER_KEK"] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
os.environ["DATABASE_URL"] = "sqlite://"

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from blixtbo import landlords
from blixtbo.adapters import bostadsformedlingen
from blixtbo.config import settings
from blixtbo.crypto import decrypt_secret, generate_seal_keypair, unwrap_dek
from blixtbo.jobs import run_job, session_cookie_from_body
from blixtbo.models import Base, Job, LandlordLogin, Notice, User
from blixtbo.scheduler import run_session_checks

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)

ADS_URL = "/AllaAnnonser/"


def _ads(flag):
    row = {"LagenhetId": 1, "AnnonsId": 2, "Url": "/bostad/1/"}
    if flag is not None:
        row["ArInloggad"] = flag
    return [row, dict(row, LagenhetId=3)]


def _site(response):
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        assert request.url.path == ADS_URL, "only the ad list may be read"
        assert request.method == "GET"
        return response(request) if callable(response) else response

    landlords.set_client_factory(lambda source: httpx.Client(transport=httpx.MockTransport(handler)))
    return seen


def _user(db):
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="email", name="Anna")
    db.add(user)
    db.commit()
    return user


@pytest.fixture(autouse=True)
def _live():
    public, private = generate_seal_keypair()
    settings.worker_seal_public = public
    settings.worker_seal_private = private
    settings.landlord_mode = "live"
    yield
    settings.worker_seal_public = ""
    settings.worker_seal_private = ""


def _client(db, user):
    from blixtbo.main import app, get_db, serializer

    def override():
        yield db

    app.dependency_overrides[get_db] = override
    settings.data_backend = "postgres"
    return TestClient(app), {"blixtbo": serializer.dumps({"uid": user.id})}


def _paste(client, cookies, value):
    return client.post("/connections/bostadsformedlingen/session", json={"cookie": value}, cookies=cookies)


def _run(db, job_id):
    job = db.get(Job, job_id)
    run_job(db, job)
    db.commit()
    return job


def _status(client, cookies, job_id):
    return client.get(f"/connections/bostadsformedlingen/session/{job_id}", cookies=cookies).json()


def _assert_nothing_saved(db, user):
    assert db.query(LandlordLogin).filter_by(user_id=user.id, source_id="bostadsformedlingen").count() == 0
    assert db.query(Notice).filter_by(user_id=user.id).count() == 0


def _flow(response, value="ASP.NET_SessionId=abc; auth=def"):
    from blixtbo.main import app

    db = Session()
    user = _user(db)
    seen = _site(response)
    client, cookies = _client(db, user)
    try:
        posted = _paste(client, cookies, value)
        assert posted.status_code == 200
        body = posted.json()
        assert body["status"] == "pending", "the paste itself never connects anything"
        assert _status(client, cookies, body["job_id"])["status"] == "pending"
        job = _run(db, body["job_id"])
        return db, user, job, _status(client, cookies, body["job_id"]), seen
    finally:
        app.dependency_overrides.clear()


def test_junk_session_is_invalid_and_nothing_is_saved():
    db, user, job, status, seen = _flow(httpx.Response(200, json=_ads(False)), "hej-jag-ar-skrap=1")
    assert seen[0].headers["cookie"] == "hej-jag-ar-skrap=1"
    assert job.status == "failed" and job.last_error == "session_invalid"
    assert job.payload == "{}"
    assert status["status"] == "invalid" and status["code"] == "session_invalid"
    assert "Inget är kopplat" in status["message"]
    _assert_nothing_saved(db, user)


def test_expired_session_redirected_to_login_is_invalid():
    db, user, job, status, _ = _flow(httpx.Response(302, headers={"location": "/minasidor/login/"}))
    assert status["status"] == "invalid" and status["code"] == "session_invalid"
    _assert_nothing_saved(db, user)


def test_unauthorized_session_is_invalid():
    db, user, job, status, _ = _flow(httpx.Response(401, text="no"))
    assert status["status"] == "invalid" and status["code"] == "session_invalid"
    _assert_nothing_saved(db, user)


def test_json_without_arinloggad_is_never_verified():
    db, user, job, status, _ = _flow(httpx.Response(200, json=_ads(None)))
    assert status["status"] == "invalid" and status["code"] == "session_unavailable"
    _assert_nothing_saved(db, user)


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, text="<html>Logga in</html>"),
        httpx.Response(200, json=[]),
        httpx.Response(200, json=[{"ArInloggad": "true"}]),
        httpx.Response(403, text="blocked"),
        httpx.Response(500, text="oops"),
        httpx.Response(200, text='[{"ArInloggad": true}] security check'),
    ],
)
def test_unreadable_answers_are_not_verified(response):
    db, user, job, status, _ = _flow(response)
    assert status["status"] == "invalid" and status["code"] == "session_unavailable"
    _assert_nothing_saved(db, user)


def test_network_error_is_not_verified():
    def boom(request):
        raise httpx.ConnectError("down")

    db, user, job, status, _ = _flow(boom)
    assert status["status"] == "invalid" and status["code"] == "session_unavailable"
    _assert_nothing_saved(db, user)


def test_valid_session_is_saved_and_activated_only_after_the_check():
    db, user, job, status, seen = _flow(httpx.Response(200, json=_ads(True)), "Cookie: ASP.NET_SessionId=abc; auth=def")
    assert seen[0].headers["cookie"] == "ASP.NET_SessionId=abc; auth=def"
    assert job.status == "done" and not job.last_error and job.payload == "{}"
    assert status["status"] == "verified"
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id="bostadsformedlingen").one()
    assert login.status == "active"
    stored = decrypt_secret(unwrap_dek(user.dek_nonce, user.dek_wrapped), login.secret_nonce, login.secret_ciphertext)
    assert stored == {"cookie": "ASP.NET_SessionId=abc; auth=def"}
    assert db.query(Notice).filter_by(user_id=user.id, kind="bankid_session").count() == 1


def test_invalid_paste_keeps_an_earlier_working_session():
    db = Session()
    user = _user(db)
    _site(httpx.Response(200, json=_ads(True)))
    client, cookies = _client(db, user)
    from blixtbo.main import app

    try:
        first = _paste(client, cookies, "good=1").json()
        _run(db, first["job_id"])
        _site(httpx.Response(200, json=_ads(False)))
        second = _paste(client, cookies, "bad=1").json()
        _run(db, second["job_id"])
        assert _status(client, cookies, second["job_id"])["status"] == "invalid"
        login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id="bostadsformedlingen").one()
        stored = decrypt_secret(unwrap_dek(user.dek_nonce, user.dek_wrapped), login.secret_nonce, login.secret_ciphertext)
        assert stored == {"cookie": "good=1"} and login.status == "active"
    finally:
        app.dependency_overrides.clear()


def test_dry_run_never_verifies():
    settings.landlord_mode = "dry-run"
    db, user, job, status, seen = _flow(httpx.Response(200, json=_ads(True)))
    assert not seen
    assert status["status"] == "invalid" and status["code"] == "session_unavailable"
    _assert_nothing_saved(db, user)


def test_landlords_without_a_verifier_are_not_connected_by_paste():
    result = landlords.verify_session("sssb", "a=b")
    assert not result.ok and result.error == "session_unsupported"


def test_status_is_owner_only_and_worker_batch_runs_queued_checks():
    from blixtbo.main import app

    db = Session()
    owner, other = _user(db), _user(db)
    _site(httpx.Response(200, json=_ads(True)))
    client, cookies = _client(db, owner)
    try:
        job_id = _paste(client, cookies, "a=b").json()["job_id"]
        from blixtbo.main import serializer

        stranger = {"blixtbo": serializer.dumps({"uid": other.id})}
        assert client.get(f"/connections/bostadsformedlingen/session/{job_id}", cookies=stranger).status_code == 404
        assert run_session_checks(db) == 1
        assert _status(client, cookies, job_id)["status"] == "verified"
    finally:
        app.dependency_overrides.clear()


def test_paste_rate_limit_and_malformed_paste():
    from blixtbo.main import app

    db = Session()
    user = _user(db)
    _site(httpx.Response(200, json=_ads(False)))
    client, cookies = _client(db, user)
    try:
        assert _paste(client, cookies, "a=b\r\nX-Evil: 1").status_code == 400
        assert _paste(client, cookies, "").status_code == 400
        codes = [_paste(client, cookies, f"a={i}").status_code for i in range(8)]
        assert codes.count(200) == 6 and codes[-1] == 429
    finally:
        app.dependency_overrides.clear()


def test_cookie_normalisation():
    assert session_cookie_from_body({"cookie": "  Cookie: a=b; c=d "}) == "a=b; c=d"
    with pytest.raises(ValueError):
        session_cookie_from_body({"cookie": "a=b\nc=d"})
    with pytest.raises(ValueError):
        session_cookie_from_body({"cookie": "å=ä"})


def test_adapter_requires_a_positive_signal():
    client = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=[{"ArInloggad": True}, {"ArInloggad": False}])))
    assert bostadsformedlingen.verify(client, "a=b").error == "session_invalid"

"""GB-52: "Skapa konto" really creates the HomeQ account, and every screen reads the same state.

Fixture-only. No socket is opened and no real account or application is ever created here.
"""

import json
from datetime import datetime, timezone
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
from blixtbo.account_steps import step_for
from blixtbo.adapters import homeq
from blixtbo.config import settings
from blixtbo.crypto import decrypt_secret, generate_seal_keypair, unwrap_dek
from blixtbo.jobs import _login_for, _store_secret, ensure_user_key, run_job, strong_password
from blixtbo.models import Base, Job, LandlordLogin, User

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)

INFO_NEW = {"token": "jwt-new", "id": 7, "has_verified_email": False, "has_kyc_verified": False}


class Site:
    """A fake api.homeq.se that records every call."""

    def __init__(self, signup=None, login=None, code=None, verify=None, check=None):
        self.seen: list[tuple[str, str, dict]] = []
        self.check = check
        self.signup = signup or (lambda body: httpx.Response(201, json={"user_info": dict(INFO_NEW)}))
        self.login = login or (lambda body: httpx.Response(200, json={"user_info": dict(INFO_NEW, token="jwt-login")}))
        self.code = code or (lambda code, auth: httpx.Response(200, json={"ok": True}))
        self.verify = verify or (lambda body: httpx.Response(200, json={"user_info": {"has_verified_email": True, "has_kyc_verified": False}}))

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = json.loads(request.content.decode()) if request.content else {}
        self.seen.append((request.method, path, body))
        assert request.headers.get("origin") == "https://www.homeq.se"
        assert "Chrome/" in request.headers.get("user-agent", "")
        if path == "/api/v1/user/profile" and request.method == "GET" and self.check is not None:
            return self.check(request.url.params.get("email", ""))
        if path == "/api/v1/user/profile" and request.method == "POST":
            return self.signup(body)
        if path == "/api/v1/user/profile/login":
            return self.login(body)
        if path.startswith("/api/v1/user/email/code_verify/"):
            return self.code(path.rsplit("/", 1)[-1], request.headers.get("authorization", ""))
        if path == "/api/v1/user/token/verify/":
            assert request.method == "POST"
            return self.verify(body)
        if path.startswith("/api/v4/applications"):
            raise AssertionError("no application may be sent in these tests")
        return httpx.Response(404, json={"error": "missing"})

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self))


@pytest.fixture(autouse=True)
def _live():
    public, private = generate_seal_keypair()
    settings.worker_seal_public = public
    settings.worker_seal_private = private
    settings.landlord_mode = "live"
    os.environ["ACCOUNT_BROWSER"] = "0"
    yield
    settings.worker_seal_public = ""
    settings.worker_seal_private = ""
    os.environ.pop("ACCOUNT_BROWSER", None)


def _user(db):
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="google", name="Julia")
    db.add(user)
    db.commit()
    return user


def _secret(user, login):
    return decrypt_secret(unwrap_dek(user.dek_nonce, user.dek_wrapped), login.secret_nonce, login.secret_ciphertext)


# --- adapter -------------------------------------------------------------------------------------


def test_signup_reads_token_from_user_info_and_asks_for_the_mailed_code():
    site = Site()
    secret: dict = {}
    result = homeq.create(site.client(), "julia@example.test", "Pw-12345678", None, secret)
    assert result.error == "needs_email" and result.pause
    assert secret["token"] == "jwt-new" and secret["password"] == "Pw-12345678"
    posts = [call for call in site.seen if call[0] == "POST"]
    assert posts == [("POST", "/api/v1/user/profile", {"email": "julia@example.test", "password": "Pw-12345678"})]


def test_email_in_use_is_account_exists_not_site_changed():
    site = Site(signup=lambda body: httpx.Response(412, json={"error": "EmailInUse", "description": "The email is already in use"}))
    result = homeq.create(site.client(), "julia@example.test", "Pw-12345678")
    assert result.error == "account_exists"
    assert "redan ett konto" in result.title
    assert all(path != "/api/v1/user/profile/login" for _, path, _ in site.seen)


def test_login_token_lives_in_user_info():
    site = Site(login=lambda body: httpx.Response(200, json={"user_info": {"token": "jwt-x", "has_verified_email": True, "has_kyc_verified": True}}))
    secret = {"username": "a@b.se", "password": "pw"}
    result = homeq.login(site.client(), secret)
    assert result.ok and result.error == "logged_in"
    assert secret["token"] == "jwt-x"


@pytest.mark.parametrize(
    "response,code",
    [
        (httpx.Response(403, json={"error": "Forbidden"}), "password_changed"),
        (httpx.Response(401, json={"error": "WrongPassword"}), "password_changed"),
        (httpx.Response(429, json={"error": "RateLimited"}), "rate_limited"),
        (httpx.Response(403, text="<html>Just a moment...</html>", headers={"content-type": "text/html"}), "captcha"),
    ],
)
def test_login_errors_are_named_honestly(response, code):
    site = Site(login=lambda body: response)
    assert homeq.login(site.client(), {"username": "a@b.se", "password": "pw"}).error == code


def test_signup_rate_limit_and_weak_password():
    limited = Site(signup=lambda body: httpx.Response(400, json={"error": "RateLimited"}))
    assert homeq.create(limited.client(), "a@b.se", "pw").error == "rate_limited"
    weak = Site(signup=lambda body: httpx.Response(400, json={"error": "PasswordValidationError"}))
    assert homeq.create(weak.client(), "a@b.se", "pw").error == "weak_password"


def test_email_code_is_sent_with_the_token_then_bankid_at_homeq_is_next():
    seen = {}

    def code(value, auth):
        seen["code"], seen["auth"] = value, auth
        return httpx.Response(200, json={})

    site = Site(code=code)
    secret = {"username": "a@b.se", "password": "pw", "token": "jwt-new"}
    result = homeq.verify_email(site.client(), secret, " 123 456 ")
    assert seen == {"code": "123456", "auth": "JWT jwt-new"}
    assert result.error == "needs_identity"
    bad = Site(code=lambda value, auth: httpx.Response(400, json={"error": "InvalidCode"}))
    assert homeq.verify_email(bad.client(), dict(secret), "000000").error == "needs_email"


def test_strong_password_has_every_class():
    for _ in range(50):
        value = strong_password()
        assert len(value) >= 20
        assert any(c.isupper() for c in value) and any(c.islower() for c in value)
        assert any(c.isdigit() for c in value) and any(not c.isalnum() for c in value)


# --- worker job ----------------------------------------------------------------------------------


def test_create_job_saves_the_account_with_token_and_pauses_for_code():
    site = Site()
    landlords.set_client_factory(lambda source: site.client())
    db = Session()
    user = _user(db)
    job = Job(user_id=user.id, source_id="homeq", kind="create_account", payload=json.dumps({"purpose": "create_account"}))
    db.add(job)
    db.commit()
    run_job(db, job)
    db.commit()
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id="homeq").one()
    assert job.status == "waiting_user" and job.payload == "{}"
    assert login.status == "needs_user" and login.last_error == "needs_email"
    stored = _secret(user, login)
    assert stored["token"] == "jwt-new" and stored["username"] == user.email and len(stored["password"]) >= 20
    step = step_for("homeq", login.status, login.last_error, login.username)
    assert step["action"] == "code" and "är skapat" in step["title"]


def test_create_job_never_overwrites_a_saved_password_when_the_account_exists():
    site = Site(signup=lambda body: httpx.Response(412, json={"error": "EmailInUse"}))
    landlords.set_client_factory(lambda source: site.client())
    db = Session()
    user = _user(db)
    ensure_user_key(user)
    login = _login_for(db, user, "homeq")
    login.status = "needs_user"
    _store_secret(user, login, {"username": user.email, "password": "the-one-julia-typed"})
    db.commit()
    job = Job(user_id=user.id, source_id="homeq", kind="create_account", payload="{}")
    db.add(job)
    db.commit()
    run_job(db, job)
    db.commit()
    db.refresh(login)
    assert login.status == "needs_user" and login.last_error == "account_exists"
    assert _secret(user, login)["password"] == "the-one-julia-typed"
    assert step_for("homeq", login.status, login.last_error, login.username)["action"] == "password"


def test_chosen_password_is_sealed_and_used():
    from blixtbo.crypto import seal_credentials

    seen = {}

    def signup(body):
        seen.update(body)
        return httpx.Response(201, json={"user_info": dict(INFO_NEW)})

    site = Site(signup=signup)
    landlords.set_client_factory(lambda source: site.client())
    db = Session()
    user = _user(db)
    sealed = seal_credentials({"username": user.email, "password": "Mitt-Eget-1!"})
    job = Job(user_id=user.id, source_id="homeq", kind="create_account", payload=json.dumps({"sealed": sealed}))
    db.add(job)
    db.commit()
    run_job(db, job)
    db.commit()
    assert seen["password"] == "Mitt-Eget-1!"
    assert job.payload == "{}"


def test_verify_email_job_uses_the_saved_token():
    site = Site()
    landlords.set_client_factory(lambda source: site.client())
    db = Session()
    user = _user(db)
    ensure_user_key(user)
    login = _login_for(db, user, "homeq")
    login.status = "needs_user"
    login.last_error = "needs_email"
    _store_secret(user, login, {"username": user.email, "password": "pw", "token": "jwt-new"})
    db.commit()
    job = Job(user_id=user.id, source_id="homeq", kind="verify_email", payload=json.dumps({"code": "123456"}))
    db.add(job)
    db.commit()
    run_job(db, job)
    db.commit()
    db.refresh(login)
    assert job.payload == "{}"
    assert login.last_error == "needs_identity"
    assert ("GET", "/api/v1/user/email/code_verify/123456", {}) in site.seen


# --- API: one state for the sheet, the list and the swipe ---------------------------------------


def _api(db, user):
    from blixtbo.main import app, get_db, serializer

    def override():
        yield db

    app.dependency_overrides[get_db] = override
    settings.data_backend = "postgres"
    return TestClient(app), {"blixtbo": serializer.dumps({"uid": user.id})}


def test_approve_shows_creating_everywhere_then_the_real_result():
    from blixtbo.main import app

    site = Site(signup=lambda body: httpx.Response(412, json={"error": "EmailInUse"}))
    landlords.set_client_factory(lambda source: site.client())
    db = Session()
    user = _user(db)
    client, cookies = _api(db, user)
    try:
        queued = client.post("/connections/homeq/approve", json={"purpose": "create_account", "method": "google", "password": "Mitt-Eget-1!"}, cookies=cookies).json()
        assert queued["job_id"] and queued["step"]["state"] == "working"
        rows = client.get("/connections", cookies=cookies).json()
        assert rows[0]["status"] == "creating" and rows[0]["step"]["state"] == "working"
        swipe = client.post("/listings/homeq-55/apply", json={"source_id": "homeq", "object_ad_id": "55"}, cookies=cookies)
        assert swipe.status_code == 409 and "Skapar kontot hos HomeQ" in swipe.json()["detail"]
        assert client.get(f"/connections/homeq/jobs/{queued['job_id']}", cookies=cookies).json()["state"] == "working"
        again = client.post("/connections/homeq/approve", json={"purpose": "create_account"}, cookies=cookies).json()
        assert again["job_id"] == queued["job_id"], "a second tap must not queue a second signup"
        job = db.get(Job, queued["job_id"])
        run_job(db, job)
        db.commit()
        polled = client.get(f"/connections/homeq/jobs/{queued['job_id']}", cookies=cookies).json()
        assert polled["state"] == "needs_step" and polled["action"] == "password" and polled["code"] == "account_exists"
        swipe = client.post("/listings/homeq-55/apply", json={"source_id": "homeq", "object_ad_id": "55"}, cookies=cookies)
        assert swipe.status_code == 409 and "redan ett konto" in swipe.json()["detail"]
    finally:
        app.dependency_overrides.clear()


def test_code_endpoint_queues_a_verify_job_without_keeping_more_than_digits():
    from blixtbo.main import app

    db = Session()
    user = _user(db)
    ensure_user_key(user)
    login = _login_for(db, user, "homeq")
    login.status = "needs_user"
    login.last_error = "needs_email"
    _store_secret(user, login, {"username": user.email, "password": "pw", "token": "t"})
    db.commit()
    client, cookies = _api(db, user)
    try:
        response = client.post("/connections/homeq/code", json={"code": "12 34 56"}, cookies=cookies).json()
        job = db.get(Job, response["job_id"])
        assert job.kind == "verify_email" and json.loads(job.payload) == {"code": "123456"}
        assert client.post("/connections/homeq/code", json={"code": "x"}, cookies=cookies).status_code == 400
    finally:
        app.dependency_overrides.clear()


def test_bankid_landlords_always_get_the_bankid_step_never_a_password_or_retry():
    step = step_for("bostadsformedlingen", "needs_user", "", "a@b.se")
    assert step["action"] == "bankid"


# --- GB-53: "already exists" only when HomeQ says so; a way back -----------------------------------


class CheckingSite(Site):
    def __init__(self, registered: dict[str, bool], **kwargs):
        super().__init__(**kwargs)
        self.registered = registered

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/user/profile" and request.method == "GET":
            email = request.url.params.get("email", "")
            self.seen.append(("GET", "/api/v1/user/profile?email", {"email": email}))
            if self.registered.get(email):
                return httpx.Response(412, json={"error": "EmailInUse"})
            return httpx.Response(200, json={})
        return super().__call__(request)


def test_refused_login_asks_homeq_whether_the_account_exists():
    refused = lambda body: httpx.Response(403, json={"error": "PermissionDenied"})
    missing = CheckingSite({}, login=refused)
    result = homeq.login(missing.client(), {"username": "ny@example.test", "password": "pw"})
    assert result.error == "no_account" and "inget konto" in result.title
    assert step_for("homeq", "needs_user", "no_account", "ny@example.test")["action"] == "create"
    known = CheckingSite({"finns@example.test": True}, login=refused)
    wrong = homeq.login(known.client(), {"username": "finns@example.test", "password": "pw"})
    assert wrong.error == "password_changed" and "finns@example.test" in wrong.body
    assert not any(method == "POST" and path == "/api/v1/user/profile" for method, path, _ in missing.seen + known.seen)


def test_approve_registers_the_email_shown_in_the_sheet():
    from blixtbo.main import app

    seen = {}

    def signup(body):
        seen.update(body)
        return httpx.Response(201, json={"user_info": dict(INFO_NEW)})

    site = Site(signup=signup)
    landlords.set_client_factory(lambda source: site.client())
    db = Session()
    user = _user(db)
    client, cookies = _api(db, user)
    try:
        bad = client.post("/connections/homeq/approve", json={"email": "inte-en-adress", "password": "Mitt-Eget-1!"}, cookies=cookies)
        assert bad.status_code == 400
        queued = client.post("/connections/homeq/approve", json={"email": "annan@example.test", "password": "Mitt-Eget-1!"}, cookies=cookies).json()
        assert db.query(LandlordLogin).filter_by(user_id=user.id, source_id="homeq").one().username == "annan@example.test"
        run_job(db, db.get(Job, queued["job_id"]))
        db.commit()
        assert seen["email"] == "annan@example.test"
    finally:
        app.dependency_overrides.clear()


def test_reset_forgets_a_broken_connection_but_never_an_active_one():
    from blixtbo.main import app

    db = Session()
    user = _user(db)
    ensure_user_key(user)
    login = _login_for(db, user, "homeq")
    login.status = "needs_user"
    login.last_error = "account_exists"
    _store_secret(user, login, {"username": user.email, "password": "wrong"})
    waiting = Job(user_id=user.id, source_id="homeq", kind="store_credentials", status="waiting_user", payload="{}", last_error="password_changed")
    db.add(waiting)
    db.commit()
    client, cookies = _api(db, user)
    try:
        assert client.post("/connections/homeq/reset", cookies=cookies).json()["ok"] is True
        assert db.query(LandlordLogin).filter_by(user_id=user.id, source_id="homeq").one_or_none() is None
        db.refresh(waiting)
        assert waiting.status == "done"
        assert client.get("/connections", cookies=cookies).json() == []
        active = _login_for(db, user, "homeq")
        active.status = "active"
        _store_secret(user, active, {"username": user.email, "password": "ok"})
        db.commit()
        assert client.post("/connections/homeq/reset", cookies=cookies).status_code == 409
    finally:
        app.dependency_overrides.clear()


# --- GB-53b: never "create" an account that exists; Koppla från is real ---------------------------


def test_create_asks_homeqs_public_check_first_and_never_posts_when_the_email_is_taken():
    site = Site(check=lambda email: httpx.Response(412, json={"error": "EmailInUse"}))
    result = homeq.create(site.client(), "julia@example.test", "Pw-12345678")
    assert result.error == "account_exists" and "Glömt lösenord" in result.body
    assert not any(method == "POST" for method, _path, _body in site.seen), "no signup POST when the account exists"


def test_create_goes_ahead_when_the_public_check_says_free():
    site = Site(check=lambda email: httpx.Response(200, json={}))
    secret: dict = {}
    result = homeq.create(site.client(), "ny@example.test", "Pw-12345678", None, secret)
    assert result.error == "needs_email" and secret["token"] == "jwt-new"
    assert ("POST", "/api/v1/user/profile", {"email": "ny@example.test", "password": "Pw-12345678"}) in site.seen


def test_email_check_endpoint_answers_true_false_and_is_rate_limited():
    from blixtbo import main as api

    taken = {"julia@example.test"}
    site = Site(check=lambda email: httpx.Response(412, json={"error": "EmailInUse"}) if email in taken else httpx.Response(200, json={}))
    landlords.set_client_factory(lambda source: site.client())
    api._EMAIL_CHECKS.clear()
    db = Session()
    user = _user(db)
    client, cookies = _api(db, user)
    try:
        assert client.post("/connections/homeq/email-check", json={"email": "julia@example.test"}, cookies=cookies).json()["registered"] is True
        assert client.post("/connections/homeq/email-check", json={"email": "ny@example.test"}, cookies=cookies).json()["registered"] is False
        assert client.post("/connections/homeq/email-check", json={"email": "nope"}, cookies=cookies).status_code == 422
        assert client.post("/connections/wahlin/email-check", json={"email": "a@b.se"}, cookies=cookies).json()["registered"] is None
        client.post("/connections/homeq/email-check", json={"email": "c@b.se"}, cookies=cookies)
        limited = client.post("/connections/homeq/email-check", json={"email": "d@b.se"}, cookies=cookies).json()
        assert limited == {"registered": None, "limited": True}
        assert not any(method == "POST" for method, _p, _b in site.seen), "the check never creates anything"
    finally:
        api.app.dependency_overrides.clear()
        api._EMAIL_CHECKS.clear()


def test_disconnect_forgets_even_an_active_login_and_closes_open_jobs():
    from blixtbo.main import app

    db = Session()
    user = _user(db)
    db.add(LandlordLogin(user_id=user.id, source_id="homeq", status="active", username="a@b.se", landlord_requires_bankid=False))
    db.add(Job(user_id=user.id, source_id="homeq", kind="keepalive", status="queued", payload="{}", run_at=datetime.now(timezone.utc)))
    db.commit()
    client, cookies = _api(db, user)
    try:
        response = client.post("/connections/homeq/disconnect", cookies=cookies).json()
        assert response["ok"] is True and response["closed_jobs"] == 1
        assert db.query(LandlordLogin).filter_by(user_id=user.id, source_id="homeq").count() == 0
        rows = client.get("/connections", cookies=cookies).json()
        assert not any(row.get("source_id") == "homeq" for row in rows)
        assert client.post("/connections/nope/disconnect", cookies=cookies).status_code == 404
    finally:
        app.dependency_overrides.clear()

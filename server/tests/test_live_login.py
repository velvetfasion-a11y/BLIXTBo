"""GB-57: live login. A real Chromium on a local mock landlord page. No real landlord, no real account."""

import asyncio
import json
import os
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

os.environ["WORKER_KEK"] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
os.environ["DATABASE_URL"] = "sqlite://"

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from blixtbo import crypto, landlords, live_browser, live_ticket
from blixtbo.config import settings
from blixtbo.crypto import decrypt_secret, generate_seal_keypair, unwrap_dek
from blixtbo.jobs import run_job
from blixtbo.live_browser import Capture, LiveSession, clean_prefill, cookie_header, jwt_valid
from blixtbo.live_sites import LIVE_SITES, NEVER_LIVE, LiveSite, host_matches, live_site, public_url
from blixtbo.models import Base, Job, LandlordLogin, Notice, User
from blixtbo.steps import StepResult

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)


@pytest.fixture(autouse=True)
def _keys():
    public, private = generate_seal_keypair()
    settings.worker_seal_public = public
    settings.worker_seal_private = private
    yield
    settings.worker_seal_public = ""
    settings.worker_seal_private = ""


# ---- pure rules ------------------------------------------------------------------------------


def test_ticket_works_once_and_forged_or_old_ones_do_not():
    token = live_ticket.issue("u1", "homeq", "login")
    first = live_ticket.redeem(token)
    assert first and first["u"] == "u1" and first["s"] == "homeq"
    assert live_ticket.redeem(token) is None
    assert live_ticket.redeem(token + "x") is None
    assert live_ticket.redeem("garbage") is None
    old = live_ticket.issue("u1", "homeq", "login")
    live_ticket.MAX_AGE, saved = -1, live_ticket.MAX_AGE
    try:
        assert live_ticket.redeem(old) is None
    finally:
        live_ticket.MAX_AGE = saved


def test_bankid_landlords_and_qasa_never_get_a_live_browser():
    for source in NEVER_LIVE:
        assert live_site(source) is None
    assert "bostadsformedlingen" not in LIVE_SITES and "qasa" not in LIVE_SITES
    assert {"homeq", "wahlin", "heimstaden", "stena", "rikshem", "victoriahem", "sssb", "uppsala"} <= set(LIVE_SITES)


def test_domains_match_the_landlord_and_its_subdomains_only():
    assert host_matches("www.homeq.se", ("homeq.se",))
    assert host_matches("homeq.se", ("homeq.se",))
    assert not host_matches("homeq.se.evil.com", ("homeq.se",))
    assert not host_matches("evilhomeq.se", ("homeq.se",))


def test_address_bar_shows_host_and_path_but_never_query_or_fragment():
    assert public_url("https://www.homeq.se/login?token=abc#x") == "https://www.homeq.se/login"
    assert public_url("javascript:alert(1)") == ""


def test_only_the_landlords_cookies_are_taken():
    cookies = [
        {"name": "sid", "value": "abc", "domain": ".sssb.se"},
        {"name": "x", "value": "1", "domain": "minasidor.sssb.se"},
        {"name": "ga", "value": "2", "domain": ".google.com"},
        {"name": "bad", "value": "a b", "domain": ".sssb.se"},
    ]
    assert cookie_header(cookies, ("sssb.se",)) == "sid=abc; x=1"


def test_token_must_be_a_live_jwt():
    import base64

    def make(exp):
        body = base64.urlsafe_b64encode(json.dumps({"exp": exp}).encode()).decode().rstrip("=")
        return f"eyJhbGciOiJIUzI1NiJ9.{body}.sig"

    assert jwt_valid(make(time.time() + 3600))
    assert not jwt_valid(make(time.time() - 10))
    assert not jwt_valid("not-a-jwt")


def test_prefill_only_takes_name_email_phone():
    data = clean_prefill({"name": "Anna Svensson", "email": "bad", "phone": "070-1<script>", "personnummer": "1"})
    assert set(data) == {"name", "email", "phone"} and data["email"] == "" and "<" not in data["phone"]


def test_sealing_takes_a_cookie_or_a_token_and_never_bankid():
    assert crypto.seal_live_session({"cookie": "a=b"})
    assert crypto.seal_live_session({"token": "eyJ.a.b"})
    for bad in ({"cookie": "a=b", "password": "x"}, {"personalnumber": "1"}, {"cookie": ""}, {"username": "a", "password": "b"}):
        with pytest.raises(ValueError):
            crypto.seal_live_session(bad)


# ---- worker: nothing is connected unless the landlord confirms --------------------------------


def _user(db):
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="email", name="Anna")
    db.add(user)
    db.commit()
    return user


def _job(db, user, source, secret):
    job = Job(user_id=user.id, source_id=source, kind="store_live_session", payload=json.dumps({"sealed": crypto.seal_live_session(secret)}))
    db.add(job)
    db.commit()
    return job


def _run(db, job):
    run_job(db, job)
    db.commit()


def test_a_confirmed_live_session_is_encrypted_and_connects(monkeypatch):
    monkeypatch.setattr(landlords, "verify_live_session", lambda s, secret: StepResult(ok=True, error="session_verified"))
    db = Session()
    user = _user(db)
    job = _job(db, user, "sssb", {"cookie": "sid=abc"})
    _run(db, job)
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id="sssb").one()
    assert job.status == "done" and job.payload == "{}" and login.status == "active"
    secret = decrypt_secret(unwrap_dek(user.dek_nonce, user.dek_wrapped), login.secret_nonce, login.secret_ciphertext)
    assert secret == {"cookie": "sid=abc"}
    assert b"sid=abc" not in login.secret_ciphertext


def test_a_session_the_landlord_rejects_is_not_saved(monkeypatch):
    monkeypatch.setattr(landlords, "verify_live_session", lambda s, secret: StepResult(ok=False, error="session_invalid"))
    db = Session()
    user = _user(db)
    job = _job(db, user, "sssb", {"cookie": "sid=abc"})
    _run(db, job)
    assert job.status == "failed" and job.last_error == "session_invalid" and job.payload == "{}"
    assert db.query(LandlordLogin).filter_by(user_id=user.id, source_id="sssb").count() == 0


def test_homeq_waiting_for_bankid_on_the_users_own_device_is_connected_but_not_active(monkeypatch):
    monkeypatch.setattr(landlords, "verify_live_session", lambda s, secret: StepResult(ok=False, error="needs_identity", title="Verifiera dig", body="BankID hos HomeQ", pause=True))
    db = Session()
    user = _user(db)
    job = _job(db, user, "homeq", {"token": "eyJ.a.b"})
    _run(db, job)
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id="homeq").one()
    assert login.status == "needs_user" and login.last_error == "needs_identity" and job.status == "done"
    assert db.query(Notice).filter_by(user_id=user.id).count() == 1


def test_bankid_landlord_jobs_are_refused():
    db = Session()
    user = _user(db)
    job = _job(db, user, "bostadsformedlingen", {"cookie": "a=b"})
    _run(db, job)
    assert job.status == "failed" and job.last_error == "refused"
    assert db.query(LandlordLogin).filter_by(user_id=user.id).count() == 0


def test_homeq_token_only_secret_logs_in_with_the_token_not_a_password():
    import httpx

    from blixtbo.adapters import homeq

    seen = []

    def handler(request):
        seen.append((request.method, request.url.path))
        return httpx.Response(200, json={"user_info": {"has_verified_email": True, "has_kyc_verified": True}})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    result = homeq.login(client, {"token": "eyJ.a.b"})
    assert result.ok and seen == [("POST", "/api/v1/user/token/verify/")], "no login call without a password"


# ---- real Chromium against a local mock landlord ---------------------------------------------

PAGES = {
    "/login": """<html><body><h1>Mock login</h1><form method=post action=/do-login>
      <input id=email name=email type=email autocomplete=email placeholder=E-post>
      <input id=first name=firstname placeholder=Förnamn>
      <input id=pass name=pw type=password></form>
      <a id=evil href="http://example.org/phish">extern</a>
      <a id=popup href="/login" target="_blank">popup</a>
      <button id=bid onclick="fetch('/api/bankid/start',{method:'POST'})">BankID</button></body></html>""",
    "/minasidor": "<html><body><h1>Mina sidor</h1><a href='/logout'>Logga ut</a></body></html>",
}


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        body = PAGES.get(path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode())

    def do_POST(self):
        if self.path.startswith("/do-login"):
            self.send_response(302)
            self.send_header("Set-Cookie", "sid=SESSION123; Path=/")
            self.send_header("Location", "/minasidor")
            self.end_headers()
        else:
            self.send_response(200)
            self.end_headers()


@pytest.fixture()
def mock_site():
    server = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    yield LiveSite("mock", "Mock", f"http://127.0.0.1:{port}/login", f"http://127.0.0.1:{port}/login", ("127.0.0.1",)), port
    server.shutdown()


def _chromium_ok():
    try:
        from playwright.sync_api import sync_playwright  # noqa: F401

        return os.path.exists(os.path.expanduser("~/.cache/ms-playwright")) or os.path.exists("/ms-playwright") or bool(os.environ.get("PLAYWRIGHT_BROWSERS_PATH"))
    except Exception:
        return False


needs_chromium = pytest.mark.skipif(not _chromium_ok(), reason="no Chromium here")


async def _until(predicate, seconds=15):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if predicate():
            return True
        await asyncio.sleep(0.2)
    return False


async def _box(session, selector):
    box = await session._page.locator(selector).first.bounding_box()
    return (box["x"] + box["width"] / 2) / session.width, (box["y"] + box["height"] / 2) / session.height


@needs_chromium
def test_live_session_streams_takes_input_blocks_and_captures_only_the_landlord_cookies(mock_site):
    site, port = mock_site

    async def scenario():
        out, captured = [], []

        async def send(item):
            out.append(item)

        async def on_capture(session, capture: Capture):
            captured.append(capture)
            return "job-1"

        session = LiveSession("t1", "user-1", site, "login", 820, 700, send, on_capture, allow_private=True)
        await session.start()
        try:
            assert await _until(lambda: any(isinstance(x, bytes) and x[:2] == b"\xff\xd8" for x in out)), "JPEG frames are streamed"
            assert await _until(lambda: any(isinstance(x, dict) and x.get("t") == "url" and x["url"].endswith("/login") for x in out))
            profile = session._dir
            assert profile.exists()
            # typing goes to the real page: tap the field, insert text
            await session.handle({"t": "tap", "x": (await _box(session, "#email"))[0], "y": (await _box(session, "#email"))[1]})
            await session.handle({"t": "text", "text": "a@b.se"})
            assert await session._page.input_value("#email") == "a@b.se"
            # "Fyll i mina uppgifter" fills name, never the password
            await session._page.fill("#email", "")
            await session.handle({"t": "prefill", "name": "Anna Svensson", "email": "anna@example.se", "phone": ""})
            assert await session._page.input_value("#email") == "anna@example.se"
            assert await session._page.input_value("#first") == "Anna"
            assert await session._page.input_value("#pass") == ""
            # an outside address is never opened in the window
            await session._page.evaluate("document.getElementById('evil').click()")
            assert await _until(lambda: any(isinstance(x, dict) and x.get("code") == "blocked" for x in out))
            assert await _until(lambda: "127.0.0.1" in session._page.url), "the landlord's page is put back"
            assert "example.org" not in session._page.url
            # BankID is never started
            await session._page.evaluate("document.getElementById('bid').click()")
            assert await _until(lambda: any(isinstance(x, dict) and x.get("code") == "bankid" for x in out))
            # a target=_blank link opens in the same window, not a second one
            await session._page.evaluate("document.getElementById('popup').click()")
            await asyncio.sleep(1)
            assert len(session._context.pages) == 1
            # internal addresses are unreachable even for the page
            blocked = await session._page.evaluate("fetch('http://169.254.169.254/').then(()=>'open').catch(()=>'blocked')")
            assert blocked == "blocked"
            # login: the landlord shows "Logga ut" and no password field
            await session._context.add_cookies([{"name": "tracker", "value": "zzz", "domain": "example.org", "path": "/"}])
            await session._page.evaluate("fetch('/do-login',{method:'POST'})")  # the landlord sets its session cookie
            await asyncio.sleep(0.5)
            await session._page.goto(f"http://127.0.0.1:{port}/minasidor")
            assert await _until(lambda: bool(captured) and any(isinstance(x, dict) and x.get("t") == "captured" for x in out))
            assert captured[0].kind == "cookie" and "tracker" not in captured[0].value
            await asyncio.wait_for(session.done.wait(), 25)
            assert not profile.exists(), "the browser profile is deleted"
            assert any(isinstance(x, dict) and x.get("t") == "closed" for x in out)
        finally:
            await session.close()

    asyncio.run(scenario())


@needs_chromium
def test_live_session_closes_after_idle_and_keeps_no_profile(mock_site, monkeypatch):
    site, _port = mock_site
    monkeypatch.setattr(live_browser, "IDLE_SECONDS", 2)

    async def scenario():
        out = []

        async def send(item):
            out.append(item)

        async def on_capture(session, capture):
            return "x"

        session = LiveSession("t2", "user-2", site, "login", 820, 700, send, on_capture, allow_private=True)
        await session.start()
        profile = session._dir
        await asyncio.wait_for(session.done.wait(), 25)
        assert session.reason == "idle" and not profile.exists()

    asyncio.run(scenario())


# ---- the websocket door --------------------------------------------------------------------


def _ws_client():
    from fastapi.testclient import TestClient

    from blixtbo import live_server

    live_server._starts.clear()
    live_server.sessions.clear()
    return TestClient(live_server.app), live_server


def test_stream_refuses_a_foreign_origin():
    client, _ = _ws_client()
    with pytest.raises(Exception):
        with client.websocket_connect("/ws", headers={"origin": "https://evil.example"}) as ws:
            ws.receive_json()


def test_stream_needs_a_valid_one_time_ticket():
    client, _ = _ws_client()
    with client.websocket_connect("/ws", headers={"origin": "https://blixtbo.se"}) as ws:
        ws.send_json({"t": "hello", "ticket": "forged"})
        assert ws.receive_json()["code"] == "auth"
    ticket = live_ticket.issue("u9", "qasa", "login")
    with client.websocket_connect("/ws", headers={"origin": "https://blixtbo.se"}) as ws:
        ws.send_json({"t": "hello", "ticket": ticket})
        assert ws.receive_json()["code"] == "unsupported", "Qasa and BankID landlords never open"
    with client.websocket_connect("/ws", headers={"origin": "https://blixtbo.se"}) as ws:
        ws.send_json({"t": "hello", "ticket": ticket})
        assert ws.receive_json()["code"] == "auth", "a ticket works once"


def test_stream_rate_limits_a_user():
    client, server = _ws_client()
    for _ in range(server.STARTS_PER_WINDOW):
        assert not server.too_many("u-rate")
    assert server.too_many("u-rate")


def test_api_hands_out_tickets_only_for_live_landlords():
    from fastapi.testclient import TestClient

    from blixtbo import live_api
    from blixtbo.main import app, get_db, serializer

    db = Session()
    user = _user(db)

    def override():
        yield db

    app.dependency_overrides[get_db] = override
    settings.data_backend = "postgres"
    live_api._starts.clear()
    client = TestClient(app)
    cookies = {"blixtbo": serializer.dumps({"uid": user.id})}
    try:
        assert client.post("/live/homeq/start", json={"mode": "login"}).status_code == 401
        ok = client.post("/live/homeq/start", json={"mode": "signup"}, cookies=cookies)
        assert ok.status_code == 200 and ok.json()["ticket"]
        assert live_ticket.redeem(ok.json()["ticket"])["u"] == user.id
        assert client.post("/live/bostadsformedlingen/start", json={}, cookies=cookies).status_code == 400
        assert client.post("/live/qasa/start", json={}, cookies=cookies).status_code == 400
        assert client.post("/live/nope/start", json={}, cookies=cookies).status_code == 404
        for _ in range(live_api.START_LIMIT):
            client.post("/live/sssb/start", json={}, cookies=cookies)
        assert client.post("/live/sssb/start", json={}, cookies=cookies).status_code == 429
    finally:
        app.dependency_overrides.clear()

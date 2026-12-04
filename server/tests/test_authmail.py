"""GB-58: reset and verification mail from our own server."""

import smtplib

import pytest
from fastapi.testclient import TestClient

from blixtbo import authmail, mailer
from blixtbo.main import app

FIREBASE_LINK = "https://blixtbo.firebaseapp.com/__/auth/action?mode=resetPassword&oobCode=CODE123&apiKey=KEY&continueUrl=https%3A%2F%2Fblixtbo.se%2F&lang=en"


class FakeSMTP:
    sent: list = []

    def __init__(self, host, port, timeout=20):
        self.host, self.port = host, port

    def __enter__(self):
        return self

    def __exit__(self, *_a):
        return False

    def login(self, user, password):
        FakeSMTP.sent.append(("login", user))

    def send_message(self, message):
        FakeSMTP.sent.append(("message", message))


@pytest.fixture(autouse=True)
def smtp_env(monkeypatch):
    FakeSMTP.sent = []
    authmail.reset_limits()
    mailer.reset_disabled_log()
    monkeypatch.setenv("SMTP_HOST", "smtp.zoho.eu")
    monkeypatch.setenv("SMTP_PORT", "465")
    monkeypatch.setenv("SMTP_USER", "support@blixtbo.se")
    monkeypatch.setenv("SMTP_PASSWORD", "pw-secret")
    monkeypatch.setenv("SMTP_FROM", "Blixtbo <support@blixtbo.se>")
    monkeypatch.setattr(smtplib, "SMTP_SSL", FakeSMTP)
    yield


def messages():
    return [item[1] for item in FakeSMTP.sent if item[0] == "message"]


def test_action_link_points_at_our_page():
    link = authmail.action_link(FIREBASE_LINK)
    assert link.startswith("https://blixtbo.se/auth/action?")
    assert "mode=resetPassword" in link and "oobCode=CODE123" in link and "lang=sv" in link
    assert "firebaseapp" not in link.replace("%3A", ":").split("continueUrl")[0]
    with pytest.raises(ValueError):
        authmail.action_link("https://example.test/?foo=1")


def test_reset_sends_swedish_html_and_text_from_support(monkeypatch):
    monkeypatch.setattr(authmail, "make_reset_link", lambda email: authmail.action_link(FIREBASE_LINK))
    client = TestClient(app)
    response = client.post("/auth/password-reset", json={"email": "Anna@Example.test"})
    assert response.json() == {"ok": True}
    (message,) = messages()
    assert message["From"] == "Blixtbo <support@blixtbo.se>"
    assert message["To"] == "anna@example.test"
    assert message["Subject"] == "Välj ett nytt lösenord hos Blixtbo"
    text = message.get_body(("plain",)).get_content()
    html = message.get_body(("html",)).get_content()
    assert "https://blixtbo.se/auth/action?mode=resetPassword" in text
    assert "Välj nytt lösenord" in html and "oobCode=CODE123" in html
    assert "pw-secret" not in text + html
    assert "inkl. moms" not in text + html


def test_unknown_address_gets_the_same_answer_and_no_mail(monkeypatch):
    monkeypatch.setattr(authmail, "make_reset_link", lambda email: None)
    response = TestClient(app).post("/auth/password-reset", json={"email": "nobody@example.test"})
    assert response.status_code == 200 and response.json() == {"ok": True}
    assert messages() == []


def test_firebase_failure_is_hidden(monkeypatch):
    def boom(email):
        raise RuntimeError("firebase down")

    monkeypatch.setattr(authmail, "make_reset_link", boom)
    response = TestClient(app).post("/auth/password-reset", json={"email": "a@example.test"})
    assert response.status_code == 200 and response.json() == {"ok": True}


def test_bad_address_is_rejected():
    for bad in ("", "no-at", "a@b", "a b@c.se"):
        assert TestClient(app).post("/auth/password-reset", json={"email": bad}).status_code == 400


def test_rate_limit_per_email_is_silent_and_per_ip_is_429(monkeypatch):
    monkeypatch.setattr(authmail, "make_reset_link", lambda email: authmail.action_link(FIREBASE_LINK))
    client = TestClient(app)
    for _ in range(6):
        assert client.post("/auth/password-reset", json={"email": "same@example.test"}, headers={"x-real-ip": "1.1.1.1"}).status_code == 200
    assert len(messages()) == authmail.LIMIT_RESET_EMAIL
    codes = [
        client.post("/auth/password-reset", json={"email": f"u{i}@example.test"}, headers={"x-real-ip": "2.2.2.2"}).status_code
        for i in range(authmail.LIMIT_RESET_IP + 2)
    ]
    assert codes[: authmail.LIMIT_RESET_IP] == [200] * authmail.LIMIT_RESET_IP
    assert codes[-1] == 429


def _token(monkeypatch, **claims):
    decoded = {"uid": "uid1", "email": "new@example.test", "email_verified": False, "firebase": {"sign_in_provider": "password"}}
    decoded.update(claims)
    monkeypatch.setattr("blixtbo.firebase_app.verify_id_token", lambda token: decoded)


def test_verify_email_sends_once_signed_in(monkeypatch):
    _token(monkeypatch)
    monkeypatch.setattr(authmail, "make_verify_link", lambda email: "https://blixtbo.se/auth/action?mode=verifyEmail&oobCode=V1&lang=sv")
    client = TestClient(app)
    assert client.post("/auth/verify-email").status_code == 401
    response = client.post("/auth/verify-email", headers={"authorization": "Bearer t"})
    assert response.json() == {"ok": True, "sent": True}
    (message,) = messages()
    assert message["Subject"] == "Bekräfta din e-postadress hos Blixtbo"
    assert message["To"] == "new@example.test"
    for _ in range(authmail.LIMIT_VERIFY_UID):
        last = client.post("/auth/verify-email", headers={"authorization": "Bearer t"})
    assert last.status_code == 429


def test_verify_email_skips_verified_and_social(monkeypatch):
    _token(monkeypatch, email_verified=True)
    assert TestClient(app).post("/auth/verify-email", headers={"authorization": "Bearer t"}).json() == {"ok": True, "sent": False}
    _token(monkeypatch, firebase={"sign_in_provider": "google.com"})
    assert TestClient(app).post("/auth/verify-email", headers={"authorization": "Bearer t"}).status_code == 400
    assert messages() == []


def test_verify_email_502_when_mail_off(monkeypatch):
    _token(monkeypatch)
    monkeypatch.setattr(authmail, "make_verify_link", lambda email: "https://blixtbo.se/auth/action?mode=verifyEmail&oobCode=V1")
    monkeypatch.delenv("SMTP_HOST")
    assert TestClient(app).post("/auth/verify-email", headers={"authorization": "Bearer t"}).status_code == 502


def test_mailer_uses_starttls_off_465(monkeypatch):
    calls = []

    class Plain(FakeSMTP):
        def starttls(self, context=None):
            calls.append("starttls")

    monkeypatch.setenv("SMTP_PORT", "587")
    monkeypatch.setattr(smtplib, "SMTP", Plain)
    assert mailer.send("a@example.test", "Hej", "Text\n\nhttps://blixtbo.se/bot") is True
    assert calls == ["starttls"]
    html = messages()[0].get_body(("html",)).get_content()
    assert '<a href="https://blixtbo.se/bot"' in html


def test_mail_prefs_and_opt_out(monkeypatch):
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from blixtbo.config import settings
    from blixtbo.main import get_db
    from blixtbo.models import Base, User

    # GB-64: own in-memory database shared by every thread, so the test no longer depends on test order.
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    db = sessionmaker(engine, expire_on_commit=False)()
    user = User(email="opt@example.test", auth_method="email", firebase_uid="optuid")
    db.add(user)
    db.commit()

    def override():
        yield db

    app.dependency_overrides[get_db] = override
    monkeypatch.setattr(settings, "firebase_project_id", "blixtbo-test")
    monkeypatch.setattr(settings, "data_backend", "postgres")
    monkeypatch.setattr("blixtbo.firebase_app.verify_id_token", lambda t: {"uid": "optuid", "email": "opt@example.test", "email_verified": True, "firebase": {"sign_in_provider": "google.com"}})
    try:
        client = TestClient(app)
        headers = {"authorization": "Bearer t"}
        assert client.get("/account/mail-prefs", headers=headers).json() == {"reminders": True}
        assert client.put("/account/mail-prefs", headers=headers, json={"reminders": "yes"}).status_code == 400
        assert client.put("/account/mail-prefs", headers=headers, json={"reminders": False}).json() == {"reminders": False}
        assert client.get("/account/mail-prefs", headers=headers).json() == {"reminders": False}
        db.expire_all()
        assert db.get(User, user.id).mail_reminders is False
    finally:
        app.dependency_overrides.pop(get_db, None)


"""GB-54: Firebase e-post/lösenord users reach the API like Google users, but only with a confirmed address."""
import os

os.environ.setdefault("FIREBASE_PROJECT_ID", "blixtbo-test")

import blixtbo.firebase_app as firebase_app
import blixtbo.main as main
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from blixtbo.models import Base, User


class FakeRequest:
    headers = {"authorization": "Bearer token"}
    cookies: dict = {}


def _db():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine)()


def _token(monkeypatch, **claims):
    monkeypatch.setattr(main.settings, "data_backend", "postgres")
    monkeypatch.setattr(main.settings, "firebase_project_id", "blixtbo-test")
    decoded = {"uid": "uid-mail", "sub": "uid-mail", "email": "Ny@Example.com", "firebase": {"sign_in_provider": "password"}}
    decoded.update(claims)
    monkeypatch.setattr(firebase_app, "verify_id_token", lambda token: dict(decoded))


def test_unconfirmed_email_password_token_is_refused(monkeypatch):
    _token(monkeypatch, email_verified=False)
    db = _db()
    assert main.user_from_firebase(FakeRequest(), db) is None
    assert db.query(User).count() == 0


def test_unconfirmed_token_never_takes_over_an_existing_account_with_that_email(monkeypatch):
    db = _db()
    db.add(User(email="ny@example.com", name="Riktig", google_sub="g-1", auth_method="google", firebase_uid="uid-google"))
    db.commit()
    _token(monkeypatch)  # no email_verified claim at all
    assert main.user_from_firebase(FakeRequest(), db) is None
    assert db.query(User).filter_by(email="ny@example.com").one().firebase_uid == "uid-google"


def test_confirmed_email_password_user_is_created_like_a_google_user(monkeypatch):
    _token(monkeypatch, email_verified=True)
    db = _db()
    user = main.user_from_firebase(FakeRequest(), db)
    assert user is not None and user.email == "ny@example.com" and user.firebase_uid == "uid-mail" and user.auth_method == "email"
    assert main.user_from_firebase(FakeRequest(), db).id == user.id


def test_google_tokens_work_as_before(monkeypatch):
    _token(monkeypatch, firebase={"sign_in_provider": "google.com"}, email_verified=True, uid="uid-g", sub="uid-g", email="g@example.com")
    db = _db()
    user = main.user_from_firebase(FakeRequest(), db)
    assert user is not None and user.auth_method == "google"


def test_auth_firebase_endpoint_sets_the_session_for_a_confirmed_email_user(monkeypatch):
    from fastapi.testclient import TestClient

    _token(monkeypatch, email_verified=True)
    db = _db()

    def override():
        yield db

    main.app.dependency_overrides[main.get_db] = override
    try:
        client = TestClient(main.app)
        ok = client.post("/auth/firebase", headers={"Authorization": "Bearer token"}, json={})
        assert ok.status_code == 200 and ok.json()["uid"] == "uid-mail" and "blixtbo=" in ok.headers.get("set-cookie", "")
        _token(monkeypatch, email_verified=False, uid="uid-other", sub="uid-other", email="other@example.com")
        assert client.post("/auth/firebase", headers={"Authorization": "Bearer token"}, json={}).status_code == 401
    finally:
        main.app.dependency_overrides.clear()

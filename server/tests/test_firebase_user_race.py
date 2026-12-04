import os

os.environ["DATABASE_URL"] = "sqlite:////tmp/blixtbo-race-test.db"
os.environ["DATA_BACKEND"] = "postgres"
os.environ["FIREBASE_PROJECT_ID"] = "blixtbo-test"

import blixtbo.main as main
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from blixtbo.models import Base, User

_DB = "/tmp/blixtbo-race-unit.db"
if os.path.exists(_DB):
    os.remove(_DB)
engine = create_engine(f"sqlite:///{_DB}", connect_args={"check_same_thread": False})
Base.metadata.create_all(engine)
Maker = sessionmaker(bind=engine)

DECODED = {"uid": "uid-race", "sub": "uid-race", "email": "Race@Example.com", "name": "Race"}


class FakeRequest:
    headers = {"authorization": "Bearer token"}
    cookies: dict = {}


def _patch(monkeypatch):
    monkeypatch.setattr(main.settings, "data_backend", "postgres")
    monkeypatch.setattr(main.settings, "firebase_project_id", "blixtbo-test")
    monkeypatch.setattr(main, "_bearer", lambda request: "token")
    import blixtbo.firebase_app as firebase_app

    monkeypatch.setattr(firebase_app, "verify_id_token", lambda token: dict(DECODED))


def test_parallel_first_request_reuses_the_row_another_request_created(monkeypatch):
    _patch(monkeypatch)
    loser = Maker()
    real_commit = loser.commit
    state = {"raced": False}

    def commit():
        # The other request creates the user between this request's lookup and its commit.
        if not state["raced"]:
            state["raced"] = True
            winner = Maker()
            winner.add(User(email="race@example.com", name="Race", google_sub="uid-race", auth_method="google", firebase_uid="uid-race"))
            winner.commit()
            winner.close()
        return real_commit()

    monkeypatch.setattr(loser, "commit", commit)
    user = main.user_from_firebase(FakeRequest(), loser)
    assert user is not None and user.firebase_uid == "uid-race"
    check = Maker()
    assert check.query(User).filter_by(firebase_uid="uid-race").count() == 1
    check.close()
    loser.close()


def test_second_call_returns_the_same_user(monkeypatch):
    _patch(monkeypatch)
    db = Maker()
    first = main.user_from_firebase(FakeRequest(), db)
    second = main.user_from_firebase(FakeRequest(), db)
    assert first.id == second.id
    db.close()

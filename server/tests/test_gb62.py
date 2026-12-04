"""GB-62: honest swipe-yes states, all listings, HomeQ floor/date, T-Centralen, no 0 kr / 0 m².

Nothing here touches a real landlord: outbound network is blocked (conftest) and LANDLORD_MODE is dry-run.
"""

import json
import os
import uuid
from datetime import datetime, timedelta, timezone

os.environ["WORKER_KEK"] = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
os.environ["DATABASE_URL"] = "sqlite://"

import httpx
from starlette.datastructures import QueryParams
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from blixtbo import geo, listing_details, listing_index, public_listings
from blixtbo.adapters import bostadsformedlingen, homeq, sssb
from blixtbo.jobs import _store_secret, ensure_user_key, run_job
from blixtbo.main import application_state, application_states
from blixtbo.models import Base, Job, LandlordLogin, User

engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
Base.metadata.create_all(engine)
Session = sessionmaker(engine, expire_on_commit=False)


def _user(db):
    user = User(email=f"{uuid.uuid4().hex[:8]}@example.test", auth_method="email", name="Anna")
    db.add(user)
    db.commit()
    return user


def _apply_job(db, user, source, listing, status="queued", error=None):
    job = Job(user_id=user.id, source_id=source, kind="apply", status=status, last_error=error, payload=json.dumps({"listing_id": listing, "source_id": source}))
    db.add(job)
    db.commit()
    return job


# 1. Swipe-yes states -------------------------------------------------------------------------------

def test_states_only_say_sent_when_the_landlord_took_it():
    db = Session()
    user = _user(db)
    cases = {
        ("queued", None): "queued",
        ("done", "applied"): "sent",
        ("done", "already_applied"): "sent",
        ("done", "not_eligible"): "not_sent",
        ("waiting_bankid", "needs_bankid"): "waiting",
        ("waiting_user", "captcha"): "waiting",
        ("failed", "apply_manual"): "waiting",
        ("failed", "no active login"): "not_sent",
        ("cancelled", "cancelled_by_user"): "cancelled",
    }
    for (status, error), expected in cases.items():
        job = _apply_job(db, user, "homeq", f"L-{status}-{error}", status, error)
        assert application_state(job)["state"] == expected, (status, error)
    bankid = application_state(_apply_job(db, user, "bostadsformedlingen", "bf-1", "waiting_bankid", "needs_bankid"))
    assert bankid["title"] == "Logga in hos Bostadsförmedlingen för att ansöka"


def test_dry_run_swipe_yes_goes_through_the_real_apply_flow():
    """HomeQ with a stored login is sent (dry-run adapter); Bostadsförmedlingen without a BankID session waits."""
    db = Session()
    user = _user(db)
    ensure_user_key(user)
    login = LandlordLogin(user_id=user.id, source_id="homeq", username="anna@example.test", status="active")
    db.add(login)
    db.commit()
    _store_secret(user, login, {"username": "anna@example.test", "password": "pw"})
    db.commit()
    homeq_job = _apply_job(db, user, "homeq", "homeq-260271")
    bf_job = _apply_job(db, user, "bostadsformedlingen", "bf-202620400")
    run_job(db, homeq_job)
    run_job(db, bf_job)
    db.commit()
    states = {row["listing_id"]: row for row in application_states(user, db)["applications"]}
    assert states["homeq-260271"]["state"] == "sent"
    assert states["bf-202620400"]["state"] == "waiting"
    assert "Logga in hos Bostadsförmedlingen" in states["bf-202620400"]["title"]


# 2. Sources ---------------------------------------------------------------------------------------

def test_qasa_is_never_requested():
    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(200, text="")

    client = httpx.Client(transport=httpx.MockTransport(handler))
    assert public_listings.qasa_listings(client, {}) == []
    public_listings.reset_cache()
    public_listings.collect(client, {})
    assert not any("qasa" in url for url in calls)
    assert public_listings.FEED_SOURCES == ("bostadsformedlingen", "homeq", "sssb")


def test_homeq_falls_back_when_the_big_ask_is_refused():
    asked = []

    def handler(request):
        amount = json.loads(request.content)["amount"]
        asked.append(amount)
        if amount > 5000:
            return httpx.Response(200, json={})
        return httpx.Response(200, json={"results": [{"id": 7, "type": "individual", "rent": 9000, "area": 40.0, "rooms": 2.0}]})

    public_listings.reset_cache()
    rows = public_listings.homeq_listings(httpx.Client(transport=httpx.MockTransport(handler)), {})
    assert asked == [10000, 3000] and [r["id"] for r in rows] == ["homeq-7"]
    public_listings.reset_cache()


def test_homeq_asks_for_every_listing():
    body = homeq.search_body({})
    assert body["amount"] == 10000 and "geo_radius" not in body
    assert "geo_radius" in homeq.search_body({"areas": ["Stockholm"]})


SSSB_JSONP = 'blixtbo({"html":{},"data":{"objektlistabilder@lagenheter":[{"objektNr":"3622-9905-002","publiceratDatum":"2026-12-03","adress":"Norra Stationsgatan 99 / 1257","omrade":"Idun","hyra":"4 841","yta":19,"typ":"1 rum & pentry","typOvergripande":"Studentetta","vaning":"2","inflyttningDatum":"2027-01-01","detaljUrl":"http://minasidor.sssb.se/lediga-bostader/lagenhet/?refid=6c2f7842","hiss":"Ja","bilder":[{"url":"//minasidor.sssb.se/bilder/?fid=abc"}],"egenskaper":[{"beskrivningKort":"Elström ingår"}]}]}})'


def test_sssb_list_parses_the_live_format():
    rows = sssb.parse_widgets(SSSB_JSONP)
    assert len(rows) == 1
    row = rows[0]
    assert row["id"] == "sssb-3622-9905-002" and row["refid"] == "6c2f7842" and row["published_at"] == "2026-12-03" and row["rent"] == 4841 and row["sqm"] == 19 and row["floor"] == 2
    assert row["address"] == "Norra Stationsgatan 99" and row["photos"] == ["https://minasidor.sssb.se/bilder/?fid=abc"]
    assert row["special"] == ["student"]


# 3. HomeQ floor and date ----------------------------------------------------------------------------

def test_homeq_object_details_give_floor_and_date():
    data = {"object_ad": {"floor": 1, "date_publish": "2026-06-01", "republish_date": None, "rent": 14000, "area": "92.00"}}
    assert homeq.parse_object(data) == {"floor": 1, "published_at": "2026-06-01", "rent": 14000, "sqm": 92}
    assert homeq.parse_object({"object_ad": {"floor": None}}) == {}


def test_homeq_project_is_a_range_and_applied_for_on_homeq():
    rows = homeq.parse_search({"results": [{"id": 1278, "type": "project", "uri": "/projekt/1278", "title": "Brf Stormlyktan", "city": " Upplands Väsby", "rent_range": [18085, 18908], "active_ads": 3, "location": {"lat": 59.519, "lon": 17.9019}}]})
    row = rows[0]
    assert row["id"] == "homeq-p1278" and row["object_ad_id"] == "" and row["manual_apply"] is True
    assert (row["rent"], row["rent_max"]) == (18085, 18908)
    assert "3 lägenheter" in row["features"] and row["city"] == "Upplands Väsby"
    project = homeq.parse_project({"publish_date": "2026-02-17", "range_information": {"rent": [18085, 18908], "area": ["87.00", "93.00"], "floor": [0, 3]}})
    assert project == {"published_at": "2026-02-17", "rent": 18085, "rent_max": 18908, "sqm": 87, "sqm_max": 93}


def test_details_merge_floor_date_and_first_seen():
    db = Session()
    now = datetime(2026, 12, 3, 15, 0, tzinfo=timezone.utc)
    rows = [{"id": "homeq-5", "source_id": "homeq", "object_ad_id": "5"}, {"id": "homeq-9", "source_id": "homeq", "object_ad_id": "9"}, {"id": "sssb-x", "source_id": "sssb"}]
    todo = listing_details.merge(db, rows, now=now)
    assert todo == ["homeq:9", "homeq:5"]  # newest id first
    assert "published_at" not in rows[0]  # not fetched yet: no made-up "today"
    assert rows[2]["published_at"] == "2026-12-03" and rows[2]["published_estimated"] is True  # SSSB has no date: first seen

    def handler(request):
        if request.url.path.endswith("/9"):
            return httpx.Response(200, json={"object_ad": {"floor": 3, "date_publish": "2026-11-30"}})
        return httpx.Response(200, json={"object_ad": {"floor": None, "date_publish": None}})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    assert listing_details.resolve_pending(db, client, todo, sleep=lambda _s: None) == 2
    again = [{"id": "homeq-5", "source_id": "homeq", "object_ad_id": "5"}, {"id": "homeq-9", "source_id": "homeq", "object_ad_id": "9"}]
    assert listing_details.merge(db, again, now=now + timedelta(days=1)) == []
    assert again[1]["floor"] == 3 and again[1]["published_at"] == "2026-11-30"
    assert "floor" not in again[0]  # still unknown -> "Våning okänd", never 0
    assert again[0]["published_at"] == "2026-12-03" and again[0]["published_estimated"] is True
    unknown = public_listings.to_listing({**again[0], "rent": 9000, "sqm": 40})
    assert unknown["floorKnown"] is False and unknown["floor"] == 0


def test_min_floor_excludes_unknown_floor_unless_asked():
    index = listing_index.ListingIndex([
        listing_index.enrich({"id": "a", "rent": 9000, "sqm": 40, "rooms": 2, "floor": 3, "floorKnown": True, "publishedAt": "2026-12-01", "sourceId": "homeq", "photos": []}),
        listing_index.enrich({"id": "b", "rent": 9000, "sqm": 40, "rooms": 2, "floor": 0, "floorKnown": False, "publishedAt": "2026-12-01", "sourceId": "homeq", "photos": []}),
    ])
    hits, _ = index.search(listing_index.Query.from_params(QueryParams("min_floor=2")))
    assert [h["id"] for h in hits] == ["a"]
    hits, _ = index.search(listing_index.Query.from_params(QueryParams("min_floor=2&floor_unknown=1")))
    assert sorted(h["id"] for h in hits) == ["a", "b"]


# 4. T-Centralen ------------------------------------------------------------------------------------

def test_stockholm_distance_is_to_t_centralen():
    near = listing_index.enrich({"id": "x", "lat": 59.3171, "lon": 18.0723, "city": "Stockholm", "municipality": "Stockholm"})  # Slussen-ish
    assert near["centreName"] == "T-Centralen" and 1.0 <= near["distanceKm"] <= 2.5
    far = listing_index.enrich({"id": "y", "lat": 59.2090, "lon": 17.6107, "city": "Södertälje", "municipality": "Södertälje"})
    assert far["centreName"] == "T-Centralen" and 25 <= far["distanceKm"] <= 30
    gbg = listing_index.enrich({"id": "z", "lat": 57.7089, "lon": 11.9746, "city": "Göteborg", "municipality": "Göteborg"})
    assert gbg["centreName"] != "T-Centralen" and gbg["distanceTCentralenKm"] is None
    assert geo.distance_to_t_centralen(57.7, 11.97) is None


# 5. Rent and size ----------------------------------------------------------------------------------

def test_bostadsformedlingen_new_build_uses_its_real_range():
    rows = bostadsformedlingen.parse_ads([{"LagenhetId": 202620400, "AnnonsId": 309777, "Gatuadress": "Hebes Gränd 26", "Kommun": "Haninge", "AntalRum": 1, "Yta": None, "Hyra": None, "Vaning": None, "Antal": 8, "LagstaHyran": 8620, "HogstaHyran": 10115, "LagstaYtan": 26, "HogstaYtan": 35, "Url": "/bostad/202620400/"}])
    row = rows[0]
    assert (row["rent"], row["rent_max"], row["sqm"], row["sqm_max"]) == (8620, 10115, 26, 35)
    assert "floor" not in row and "8 lägenheter" in row["features"]
    listing = public_listings.to_listing(row)
    assert listing["rent"] == 8620 and listing["rentMax"] == 10115 and listing["sqmMax"] == 35 and listing["floorKnown"] is False


def test_snapshot_never_holds_a_zero_rent_or_size():
    public_listings.reset_cache()
    public_listings.reset_index()
    now = 10**12
    public_listings._cache.update({
        "homeq": (now, [{"id": "homeq-1", "source_id": "homeq", "object_ad_id": "1", "rent": 0, "sqm": 0, "address": "A"}, {"id": "homeq-2", "source_id": "homeq", "object_ad_id": "2", "rent": 9000, "sqm": 40, "address": "B"}]),
        "bf": (now, []),
        "sssb": (now, []),
    })
    index = public_listings.snapshot_index(httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(500))))
    ids = [item["id"] for item in index.search(listing_index.Query.from_params(QueryParams("")))[0]]
    assert ids == ["homeq-2"]
    public_listings.reset_cache()
    public_listings.reset_index()


def test_first_seen_survives_a_key_the_background_fetch_just_wrote(monkeypatch):
    db = Session()
    db.add(listing_details.ListingDetail(key="homeq:77", status="ok", floor=2))
    db.commit()
    real_query = db.query

    class Blind:
        def filter(self, *_a):
            return self

        def all(self):
            return []

    monkeypatch.setattr(db, "query", lambda *_a: Blind())  # as if the fetch wrote homeq:77 after our lookup
    rows = [{"id": "homeq-77", "source_id": "homeq", "object_ad_id": "77"}, {"id": "homeq-78", "source_id": "homeq", "object_ad_id": "78"}]
    listing_details.merge(db, rows)
    monkeypatch.setattr(db, "query", real_query)
    keys = {d.key: d.status for d in db.query(listing_details.ListingDetail).all()}
    assert keys.get("homeq:77") == "ok" and keys.get("homeq:78") == "new"


def test_long_source_ids_fit_the_key_column():
    key = listing_details.key_for({"id": "sssb-" + "6a" * 60, "source_id": "sssb"})
    assert len(key) <= 80 and key.startswith("sssb:#")
    assert key == listing_details.key_for({"id": "sssb-" + "6a" * 60, "source_id": "sssb"})


def test_details_wait_out_homeq_rate_limit():
    db = Session()
    calls = {"n": 0}
    waits = []

    def handler(request):
        calls["n"] += 1
        if calls["n"] == 2:
            return httpx.Response(429)
        return httpx.Response(200, json={"object_ad": {"floor": 1, "date_publish": "2026-12-01"}})

    client = httpx.Client(transport=httpx.MockTransport(handler))
    done = listing_details.resolve_pending(db, client, ["homeq:3", "homeq:2", "homeq:1"], sleep=waits.append)
    assert done == 3 and listing_details.BACKOFF_SECONDS in waits

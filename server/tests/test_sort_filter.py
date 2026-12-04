"""GB-56: Sweden-wide sort, filter, distance to the kommun centre, geocode cache."""

import httpx
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.datastructures import QueryParams

from blixtbo import geo, geocode, listing_index, public_listings
from blixtbo.adapters import bostadsformedlingen, homeq
from blixtbo.models import Base


def _row(i, **extra):
    row = {
        "id": f"x-{i}",
        "source_id": "bostadsformedlingen",
        "address": f"Gata {i}",
        "city": "Stockholm",
        "area": "",
        "rent": 8000,
        "sqm": 40,
        "rooms": 2,
        "floor": 2,
        "lat": 59.3326,
        "lon": 18.0649,
        "published_at": "2026-11-26",
        "queue_type": "kotid",
        "contract": "tillsvidare",
    }
    row.update(extra)
    return row


def _index(rows):
    return listing_index.ListingIndex([public_listings.to_listing(row) for row in rows])


def _q(qs: str) -> listing_index.Query:
    return listing_index.Query.from_params(QueryParams(qs))


def _ids(index, qs, **kw):
    items, total = index.search(_q(qs), **kw)
    assert total >= len(items)
    return [item["id"] for item in items]


# ---------------------------------------------------------------- geo


def test_all_290_kommuner_have_code_name_lan_and_a_point():
    kommuner = geo.kommuner()
    assert len(kommuner) == 290
    assert len({k["code"] for k in kommuner}) == 290
    assert len(geo.lan_list()) == 21
    for item in kommuner:
        assert len(item["code"]) == 4 and item["name"] and item["lanName"].endswith("län")
        assert geo.valid_point(item["lat"], item["lon"]), item
    names = {k["name"] for k in kommuner}
    assert {"Stockholm", "Göteborg", "Malmö", "Kiruna", "Gotland", "Malung-Sälen"} <= names


def test_haversine_known_distance():
    stockholm = geo.resolve_kommun("Stockholm")
    goteborg = geo.resolve_kommun("Göteborg")
    km = geo.haversine_km(stockholm["lat"], stockholm["lon"], goteborg["lat"], goteborg["lon"])
    assert 385 < km < 410


def test_resolve_kommun_from_locality_name_and_coordinates():
    assert geo.resolve_kommun("Ösmo")["name"] == "Nynäshamn"
    assert geo.resolve_kommun("Tumba")["name"] == "Botkyrka"
    assert geo.resolve_kommun("Stockholms stad")["name"] == "Stockholm"
    # "Spånga" exists in several kommuner: with no point it is not guessed, with a point the nearest wins.
    assert geo.resolve_kommun("Spånga") is None
    assert geo.resolve_kommun("Spånga", lat=59.38, lon=17.90)["name"] == "Stockholm"
    assert geo.resolve_kommun("Finns inte på riktigt") is None


def test_distance_needs_real_coordinates_and_rejects_nonsense():
    stockholm = geo.resolve_kommun("Stockholm")
    assert geo.distance_to_centre(stockholm, None, None) is None
    assert geo.distance_to_centre(stockholm, "x", "y") is None
    assert geo.distance_to_centre(stockholm, 0.0, 0.0) is None
    assert geo.distance_to_centre(None, 59.3, 18.0) is None
    near = geo.distance_to_centre(stockholm, 59.35, 18.07)
    assert near is not None and 2 < near < 3.5
    kiruna = geo.resolve_kommun("Kiruna")
    assert geo.distance_to_centre(kiruna, 59.35, 18.07) is None  # a pin 1 200 km from its own kommun is wrong


def test_listing_carries_distance_kommun_and_lan():
    listing = public_listings.to_listing(_row(1, city="Göteborg", lat=57.7200, lon=11.9700))
    assert listing["kommun"] == "Göteborg" and listing["kommunCode"] == "1480"
    assert listing["lan"] == "Västra Götalands län" and listing["lanCode"] == "14"
    assert 0 < listing["distanceKm"] < 2.5 and listing["centreName"] == "Göteborg"
    unknown = public_listings.to_listing(_row(2, lat=None, lon=None))
    assert unknown["distanceKm"] is None and unknown["centreName"] == "" and unknown["lat"] is None


# ---------------------------------------------------------------- adapters


def test_bf_adapter_reads_coordinates_flags_and_queue():
    rows = bostadsformedlingen.parse_ads(
        [
            {
                "LagenhetId": 1, "AnnonsId": 2, "Gatuadress": "Hanstavägen 49", "Kommun": "Stockholm", "Stadsdel": "Kista", "Vaning": 11,
                "AntalRum": 1, "Yta": 24, "Hyra": 6461, "KoordinatLatitud": 59.40395, "KoordinatLongitud": 17.94426,
                "Balkong": False, "Hiss": True, "Student": True, "Korttid": False, "BostadSnabbt": True, "Lagenhetstyp": "Studentlägenhet",
                "TillgangligNedsattRorelseformaga": True, "Url": "/bostad/1/",
            }
        ]
    )
    row = rows[0]
    assert (row["lat"], row["lon"]) == (59.40395, 17.94426)
    assert row["special"] == ["student"] and row["contract"] == "tillsvidare" and row["queue_type"] == "snabben"
    assert sorted(row["amenities"]) == ["accessible", "elevator"]
    listing = public_listings.to_listing(row)
    assert listing["kommun"] == "Stockholm" and 9 < listing["distanceKm"] < 12


def test_bf_adapter_ignores_impossible_coordinates():
    row = bostadsformedlingen.parse_ads([{"LagenhetId": 1, "KoordinatLatitud": 0, "KoordinatLongitud": 0, "Gatuadress": "A 1"}])[0]
    assert "lat" not in row
    assert public_listings.to_listing(row)["distanceKm"] is None


def test_homeq_adapter_reads_location_county_audience_and_short_lease():
    rows = homeq.parse_search(
        {
            "results": [
                {"id": 7, "title": "Suellsgatan 14 A", "city": "Landskrona", "municipality": "Landskrona", "county": "Skåne län",
                 "location": {"lat": 55.8776, "lon": 12.8305}, "rent": 5106, "rooms": 1.0, "area": 36.0, "date_access": "1970-01-01",
                 "audience": "student", "is_short_lease": True, "uri": "/lagenhet/7"},
                {"id": 8, "title": "B 2", "city": "Malmö", "location": None, "rent": 9000, "rooms": 2, "area": 50, "audience": ["everyone"]},
            ]
        }
    )
    first, second = rows
    assert first["municipality"] == "Landskrona" and first["county"] == "Skåne län"
    assert first["move_in"] == "" and first["sqm"] == 36
    assert first["special"] == ["student", "short"] and first["contract"] == "korttid" and first["queue_type"] == "kopoang"
    assert "lat" not in second and second["special"] == [] and second["contract"] == "tillsvidare"
    listing = public_listings.to_listing(first)
    assert listing["kommunCode"] == "1282" and listing["lanCode"] == "12" and listing["distanceKm"] is not None


# ---------------------------------------------------------------- filters


def test_location_filter_unions_lan_kommun_and_area_and_covers_the_country():
    rows = [
        _row(1, city="Stockholm"),
        _row(2, city="Göteborg", lat=57.71, lon=11.97),
        _row(3, city="Kiruna", lat=67.86, lon=20.23),
        _row(4, city="Ösmo", lat=58.99, lon=17.90),
        _row(5, city="Stockholm", area="Kista"),
    ]
    index = _index(rows)
    assert set(_ids(index, "kommun=1480")) == {"x-2"}
    assert set(_ids(index, "lan=25")) == {"x-3"}
    assert set(_ids(index, "lan=01")) == {"x-1", "x-4", "x-5"}
    assert set(_ids(index, "kommun=1480&lan=25&areas=Kista")) == {"x-2", "x-3", "x-5"}
    assert set(_ids(index, "q=kiruna")) == {"x-3"}
    assert len(_ids(index, "")) == 5


def test_numeric_filters_rooms_area_rent_and_legacy_params():
    rows = [_row(1, rent=6000, sqm=25, rooms=1), _row(2, rent=9000, sqm=45, rooms=2), _row(3, rent=12000, sqm=80, rooms=4), _row(4, rent=0, sqm=60, rooms=5), _row(5, rent=30000, sqm=120, rooms=6)]
    index = _index(rows)
    assert set(_ids(index, "max_rent=9000")) == {"x-1", "x-2", "x-4"}  # unknown rent is not hidden
    assert set(_ids(index, "max_rent=20000")) == {f"x-{i}" for i in range(1, 6)}  # the slider's top stop means no limit
    assert set(_ids(index, "rooms_min=2&rooms_max=4")) == {"x-2", "x-3"}
    assert set(_ids(index, "rooms=5%2B")) == {"x-4", "x-5"}
    assert set(_ids(index, "rooms=2")) == {"x-2"}
    assert set(_ids(index, "sqm_min=40&sqm_max=100")) == {"x-2", "x-3", "x-4"}
    assert set(_ids(index, "min_sqm=100")) == {"x-5"}


def test_floor_filter_exclude_ground_and_unknown_floor():
    rows = [_row(1, floor=0), _row(2, floor=1), _row(3, floor=3), {k: v for k, v in _row(4).items() if k != "floor"}]
    index = _index(rows)
    assert set(_ids(index, "exclude_ground=1")) == {"x-2", "x-3"}
    assert set(_ids(index, "min_floor=2")) == {"x-3"}
    assert set(_ids(index, "min_floor=2&floor_unknown=1")) == {"x-3", "x-4"}
    assert set(_ids(index, "")) == {"x-1", "x-2", "x-3", "x-4"}


def test_move_in_contract_queue_special_amenity_and_source_filters():
    rows = [
        _row(1, move_in="2027-01-01", contract="tillsvidare", queue_type="kotid", special=[], amenities=["balcony", "elevator"]),
        _row(2, move_in="2027-06-01", contract="korttid", queue_type="kopoang", special=["short"], amenities=["balcony"], source_id="homeq"),
        _row(3, contract="tillsvidare", queue_type="snabben", special=["student"], amenities=[]),
        _row(4, queue_type="kotid", special=["senior"], amenities=["elevator"]),
    ]
    index = _index(rows)
    assert set(_ids(index, "move_in_by=2027-03-01")) == {"x-1", "x-3", "x-4"}  # unknown date is kept, a later one is not
    assert set(_ids(index, "contract=korttid")) == {"x-2"}
    assert set(_ids(index, "queue=kopoang&queue=snabben")) == {"x-2", "x-3"}
    assert set(_ids(index, "special_hide=student&special_hide=short")) == {"x-1", "x-4"}
    assert set(_ids(index, "special_only=student&special_only=senior")) == {"x-3", "x-4"}
    assert set(_ids(index, "amenities=balcony&amenities=elevator")) == {"x-1"}
    assert set(_ids(index, "hidden_sources=homeq")) == {"x-1", "x-3", "x-4"}
    assert set(_ids(index, "sources=homeq")) == {"x-2"}


def test_distance_filter_hides_unknown_positions():
    rows = [_row(1, lat=59.34, lon=18.07), _row(2, lat=59.45, lon=18.30), _row(3, lat=None, lon=None)]
    index = _index(rows)
    assert _ids(index, "max_distance_km=5") == ["x-1"]
    assert set(_ids(index, "max_distance_km=50")) == {"x-1", "x-2"}


# ---------------------------------------------------------------- sorting


def test_sort_options():
    rows = [
        _row(1, rent=9000, sqm=30, lat=59.40, lon=18.20, published_at="2026-11-20", deadline_at="2099-01-02", move_in="2027-03-01"),
        _row(2, rent=7000, sqm=70, lat=59.335, lon=18.07, published_at="2026-11-26", deadline_at="2099-01-01", move_in="2027-01-01"),
        _row(3, rent=12000, sqm=100, lat=None, lon=None, published_at="2026-11-22", move_in=""),
        _row(4, rent=0, sqm=0, lat=59.37, lon=18.0, published_at="", deadline_at="2000-01-01"),
    ]
    index = _index(rows)
    assert _ids(index, "sort=hyra_asc") == ["x-2", "x-1", "x-3", "x-4"]
    assert _ids(index, "sort=hyra_desc") == ["x-3", "x-1", "x-2", "x-4"]
    assert _ids(index, "sort=hyra_kvm")[:3] == ["x-2", "x-3", "x-1"] and _ids(index, "sort=hyra_kvm")[-1] == "x-4"
    assert _ids(index, "sort=yta_desc") == ["x-3", "x-2", "x-1", "x-4"]
    assert _ids(index, "sort=centrum")[0] == "x-2" and _ids(index, "sort=centrum")[-1] == "x-3"  # no position: last
    assert _ids(index, "sort=nyast") == ["x-2", "x-3", "x-1", "x-4"]
    assert _ids(index, "sort=deadline")[:2] == ["x-2", "x-1"]  # soonest first, expired and missing after
    assert _ids(index, "sort=inflyttning")[:2] == ["x-2", "x-1"]
    assert _ids(index, "sort=nonsense") == _ids(index, "sort=relevans")


def test_sort_near_me_uses_the_given_position_and_puts_unknown_last():
    rows = [_row(1, lat=59.3326, lon=18.0649), _row(2, lat=57.7089, lon=11.9746), _row(3, lat=None, lon=None)]
    index = _index(rows)
    gothenburg = "near_lat=57.70&near_lon=11.97"
    items, _ = index.search(_q(f"sort=narmast_mig&{gothenburg}"))
    assert [i["id"] for i in items] == ["x-2", "x-1", "x-3"]
    assert items[0]["distanceMeKm"] < 2 and items[1]["distanceMeKm"] > 350 and items[2]["distanceMeKm"] is None
    # No position given: "narmast_mig" is not honoured and nothing is invented.
    plain, _ = index.search(_q("sort=narmast_mig"))
    assert all("distanceMeKm" not in item for item in plain)


def test_pagination_and_count():
    index = _index([_row(i, rent=5000 + i) for i in range(10)])
    page, total = index.search(_q("sort=hyra_asc"), limit=3, offset=2)
    assert total == 10 and [i["id"] for i in page] == ["x-2", "x-3", "x-4"]
    assert index.search(_q(""), limit=0)[0] == []
    assert index.count(_q("max_rent=5004")) == 5


# ---------------------------------------------------------------- facets


def test_facets_only_offer_what_has_data():
    rows = [_row(1, amenities=["balcony"], special=["student"]), _row(2, lat=None, lon=None, source_id="homeq", queue_type="kopoang")]
    facets = _index(rows).facets()
    assert [a["id"] for a in facets["amenities"]] == ["balcony"]
    assert [s["id"] for s in facets["special"]] == ["student"]
    assert {q["id"] for q in facets["queueTypes"]} == {"kotid", "kopoang"}
    assert "pets" not in {a["id"] for a in facets["amenities"]}
    assert "Husdjur tillåtet" in facets["noData"]["amenities"] and "Lotteri" in facets["noData"]["queueTypes"]
    assert facets["ranges"]["moveIn"] is None and facets["hasDistance"] is True
    empty = _index([_row(1, lat=None, lon=None)]).facets()
    assert empty["hasDistance"] is False and empty["ranges"]["distanceKm"] is None


# ---------------------------------------------------------------- API


@pytest.fixture
def api(monkeypatch):
    from fastapi.testclient import TestClient

    from blixtbo.main import app

    rows = [_row(1, rent=7000), _row(2, rent=9000, city="Göteborg", lat=57.7, lon=11.97), _row(3, rent=5000, lat=None, lon=None)]
    monkeypatch.setattr(public_listings, "collect", lambda client, filters: rows)
    public_listings.reset_index()
    yield TestClient(app)
    public_listings.reset_index()


def test_listings_endpoint_filters_sorts_and_returns_facets(api):
    assert api.get("/listings?lan=14").json()["total"] == 1
    body = api.get("/listings?sort=hyra_asc").json()
    assert [x["id"] for x in body["listings"]] == ["x-3", "x-1", "x-2"]
    assert body["total"] == 3 and body["facets"]["total"] == 3
    one = api.get("/listings?kommun=1480").json()
    assert [x["id"] for x in one["listings"]] == ["x-2"] and one["listings"][0]["distanceKm"] is not None
    assert api.get("/listings?limit=0").json()["listings"] == []
    # old clients keep working
    assert api.get("/listings?areas=&max_rent=20000&rooms=any&min_sqm=0&min_floor=0").json()["total"] == 3


def test_count_and_geo_endpoints(api):
    assert api.get("/listings/count?max_rent=7000").json() == {"total": 2, "all": 3}
    geo_body = api.get("/geo/kommuner").json()
    assert len(geo_body["kommuner"]) == 290 and len(geo_body["lan"]) == 21


def test_homeq_can_be_switched_off(monkeypatch):
    from blixtbo.config import settings

    monkeypatch.setattr(settings, "homeq_public_listings", False)
    public_listings.reset_cache()

    def boom(*a, **k):
        raise AssertionError("HomeQ must not be called")

    assert public_listings.homeq_listings(httpx.Client(transport=httpx.MockTransport(boom)), {}) == []


# ---------------------------------------------------------------- geocode


def _db():
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    return sessionmaker(engine, expire_on_commit=False)()


def test_geocode_caches_hits_and_misses_and_keeps_to_one_request_per_second():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(dict(request.url.params))
        assert "Blixtbo" in request.headers["user-agent"]
        street = request.url.params["street"]
        if street == "Storgatan 1":
            return httpx.Response(200, json=[{"lat": "59.1950", "lon": "17.8300"}])
        if street == "Okänd väg 9":
            return httpx.Response(200, json=[])
        return httpx.Response(200, json=[{"lat": "67.85", "lon": "20.22"}])  # Kiruna: nowhere near Botkyrka

    db = _db()
    sleeps = []
    client = httpx.Client(transport=httpx.MockTransport(handler))
    wanted = [("Storgatan 1", "Tumba"), ("Okänd väg 9", "Tumba"), ("Fel plats 3", "Tumba"), ("Storgatan 1", "Tumba")]
    made = geocode.resolve_pending(db, client, wanted, sleep=sleeps.append)
    assert made == 3 and len(calls) == 3 and sleeps == [geocode.MIN_GAP_SECONDS] * 2
    key = geocode.cache_key("Storgatan 1", "Tumba")
    assert geocode.cached_point(db, key) == (59.195, 17.83)
    assert geocode.cached_point(db, geocode.cache_key("Okänd väg 9", "Tumba")) is None
    assert geocode.cached_point(db, geocode.cache_key("Fel plats 3", "Tumba")) is None  # wrong kommun: discarded
    # everything is cached now, including the misses: no second round of requests
    assert geocode.resolve_pending(db, client, wanted, sleep=sleeps.append) == 0
    assert len(calls) == 3


def test_geocode_stops_on_error_without_caching_anything():
    db = _db()
    client = httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(429, text="slow down")))
    assert geocode.resolve_pending(db, client, [("A 1", "Tumba"), ("B 2", "Tumba")], sleep=lambda s: None) == 0
    assert geocode.needs_lookup(db, geocode.cache_key("A 1", "Tumba"))


def test_snapshot_uses_geocoded_point_for_rows_without_coordinates(monkeypatch):
    db_factory = None
    engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    db_factory = sessionmaker(engine, expire_on_commit=False)
    with db_factory() as db:
        from blixtbo.models import GeocodeCache

        db.add(GeocodeCache(key=geocode.cache_key("Storgatan 1", "Tumba"), status="ok", lat=59.195, lon=17.83))
        db.commit()
    rows = [_row(1, address="Storgatan 1", city="Tumba", lat=None, lon=None)]
    monkeypatch.setattr(public_listings, "collect", lambda client, filters: rows)
    started = []
    monkeypatch.setattr(geocode, "start_background", lambda factory, wanted: started.append(wanted) or True)
    public_listings.reset_index()
    index = public_listings.snapshot_index(httpx.Client(), db_factory)
    item = index.items[0]
    assert item["lat"] == 59.195 and item["kommun"] == "Botkyrka" and item["distanceKm"] is not None
    assert started == []
    public_listings.reset_index()

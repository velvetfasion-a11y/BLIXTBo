"""SSSB WordPress password login. Student housing only.

The username is whatever the member types. The public form labels it as a personal identity number,
but it is stored only as username. reCAPTCHA responses pause the job. We never solve them.
"""

import re

import httpx

from blixtbo.adapters.common import absolute, captcha, has_field, request
from blixtbo.guard import RobotsBlocked, SiteGuard
from blixtbo.steps import StepResult, finished, paused

ORIGIN = "https://minasidor.sssb.se"
LOGIN_PAGE = ORIGIN + "/login/"
LOGIN_POST = ORIGIN + "/wp-login.php"
WIDGETS = ORIGIN + "/widgets/"

USER_FIELD = "log"
PASS_FIELD = "pwd"


def _headers(cookie: str = "") -> dict[str, str]:
    headers = {"Accept": "text/html"}
    if cookie:
        headers["Cookie"] = cookie
    return headers


def login(client: httpx.Client, secret: dict, guard: SiteGuard | None = None, *, keepalive: bool = False) -> StepResult:
    try:
        page = request(client, "GET", LOGIN_PAGE, guard, follow_redirects=False)
    except RobotsBlocked:
        return paused("captcha", "SSSB tillåter inte anropet", "Robots.txt spärrar inloggningen. Inget skickades.")
    if keepalive and page.status_code >= 500:
        return paused("unreachable", "Vi når inte SSSB just nu", "Vi försöker igen senare.")
    if keepalive and page.status_code == 429:
        return paused("rate_limited", "SSSB vill att du tar över", "SSSB ber oss vänta. Vi försöker inte igen nu.")
    if captcha(page.status_code, page.text):
        return paused("captcha", "SSSB vill att du tar över", "SSSB visar en kontroll. Logga in själv och klistra in sessionen. Vi försöker inte igen.")
    if not has_field(page.text, USER_FIELD) or not has_field(page.text, PASS_FIELD):
        return paused("site_changed", "SSSB har ändrat inloggningen", "Fälten log och pwd saknas. Inget skickades.")
    form = {
        USER_FIELD: str(secret.get("username") or ""),
        PASS_FIELD: str(secret.get("password") or ""),
        "redirect_to": ORIGIN,
    }
    try:
        sent = request(
            client,
            "POST",
            LOGIN_POST,
            guard,
            data=form,
            headers={"Content-Type": "application/x-www-form-urlencoded", "Referer": LOGIN_PAGE},
            follow_redirects=False,
        )
    except RobotsBlocked:
        return paused("captcha", "SSSB tillåter inte anropet", "Inget skickades.")
    if keepalive and sent.status_code >= 500:
        return paused("unreachable", "Vi når inte SSSB just nu", "Vi försöker igen senare.")
    if keepalive and sent.status_code == 429:
        return paused("rate_limited", "SSSB vill att du tar över", "SSSB ber oss vänta. Vi försöker inte igen nu.")
    if captcha(sent.status_code, sent.text):
        return paused("captcha", "SSSB vill att du tar över", "SSSB visar en kontroll efter inloggningen. Vi försöker inte igen.")
    lowered = sent.text.lower()
    if "felaktigt" in lowered or "incorrect" in lowered or "ogiltigt" in lowered:
        return paused("password_changed", "Lösenordet hos SSSB stämmer inte", "Kontrollera användarnamn och lösenord.")
    if sent.status_code in (301, 302, 303, 307, 308):
        loc = (sent.headers.get("location") or "").lower()
        if "wp-login" in loc or "login" in loc and "fel" in loc:
            return paused("password_changed", "Lösenordet hos SSSB stämmer inte", "Kontrollera användarnamn och lösenord.")
        return finished("SSSB är kopplat", "Inloggningen hos SSSB fungerar.", "logged_in")
    if sent.status_code == 200 and has_field(sent.text, PASS_FIELD):
        return paused("password_changed", "Lösenordet hos SSSB stämmer inte", "Kontrollera användarnamn och lösenord.")
    if sent.status_code >= 400:
        return paused("site_changed", "SSSB har ändrat inloggningen", "Svaret gick inte att tolka.")
    return finished("SSSB är kopplat", "Inloggningen hos SSSB fungerar.", "logged_in")


def _flat_number(payload: dict) -> str:
    """The flat's own number (objektNr, e.g. 3622-9905-002) from the listing id `sssb-3622-9905-002`."""
    listing_id = str(payload.get("listing_id") or "")
    return listing_id[len("sssb-"):] if listing_id.startswith("sssb-") else ""


def _fresh_refid(client: httpx.Client, payload: dict, guard: SiteGuard | None) -> tuple[str, bool]:
    """GB-64: SSSB's refid changes on every fetch, so an application that waited in the queue holds a dead one.
    Look the flat up by its number in the public list right now. Returns (refid, list_read_ok)."""
    number = _flat_number(payload)
    if not number:
        return "", False
    try:
        response = request(client, "GET", LIST_URL, guard, headers={"Accept": "*/*"}, follow_redirects=False)
        if response.status_code != 200 or captcha(response.status_code, response.text):
            return "", False
        rows = parse_widgets(response.text)
    except RobotsBlocked:
        return "", False
    except Exception:
        return "", False
    for row in rows:
        if row.get("id") == f"sssb-{number}":
            return str(row.get("refid") or ""), True
    return "", bool(rows)


def _interest(client: httpx.Client, payload: dict, guard: SiteGuard | None, cookie: str = "") -> StepResult:
    refid = str(payload.get("refid") or "")
    url = str(payload.get("listing_url") or "")
    fresh, list_ok = _fresh_refid(client, payload, guard)
    if fresh:
        refid, url = fresh, f"{ORIGIN}/lediga-bostader/lagenhet/?refid={fresh}"
    elif list_ok:
        return StepResult(ok=False, error="listing_gone", title="Lägenheten finns inte kvar hos SSSB", body="SSSB visar inte lägenheten längre. Inget skickades.", pause=False)
    if not url and refid:
        url = f"{ORIGIN}/lediga-bostader/lagenhet/?refid={refid}"
    if not url:
        return paused("site_changed", "Annonsens id saknas", "SSSB-annonsen saknar refid. Inget skickades.")
    try:
        page = request(client, "GET", url, guard, headers=_headers(cookie), follow_redirects=False)
    except RobotsBlocked:
        return paused("captcha", "SSSB tillåter inte anropet", "Inget skickades.")
    if page.status_code in (401, 403) or "wp-login" in (page.headers.get("location") or ""):
        return paused("session_expired", "Inloggningen hos SSSB har gått ut", "Logga in en gång till.")
    if captcha(page.status_code, page.text):
        return paused("captcha", "SSSB vill att du tar över", "Inget skickades.")
    lowered = page.text.lower()
    if "intyg" in lowered and ("saknas" in lowered or "ladda upp" in lowered):
        return paused("needs_profile", "Ladda upp intyg hos SSSB", "SSSB vill ha studentintyg innan du kan anmäla intresse. Gör det själv på Mina sidor.")
    if "inte behörig" in lowered or "uppfyller inte" in lowered or "endast studenter" in lowered or "not eligible" in lowered:
        return finished("Inte aktuell hos SSSB", "SSSB säger att du inte är behörig. Studentbostäder kräver studier som ger CSN.", "not_eligible")
    if "redan" in lowered and "intresse" in lowered:
        return finished("Redan anmält hos SSSB", "Du har redan anmält intresse.", "already_applied")
    form = None
    for block in re.finditer(r"<form\b[^>]*>[\s\S]*?</form>", page.text, flags=re.I):
        if re.search(r"intresse", block.group(0), flags=re.I):
            form = block.group(0)
            break
    if form is None:
        return paused("site_changed", "Intresseknappen saknas hos SSSB", "Inget skickades.")
    action = re.search(r'action="([^"]*)"', form, flags=re.I)
    from blixtbo.adapters.common import input_values

    try:
        sent = request(
            client,
            "POST",
            absolute(url, action.group(1) if action else url),
            guard,
            data=input_values(form),
            headers={"Content-Type": "application/x-www-form-urlencoded", "Referer": url, **_headers(cookie)},
            follow_redirects=False,
        )
    except RobotsBlocked:
        return paused("captcha", "SSSB tillåter inte anropet", "Inget skickades.")
    if captcha(sent.status_code, sent.text):
        return paused("captcha", "SSSB vill att du tar över", "Vi försöker inte igen.")
    if "inte behörig" in sent.text.lower() or "endast student" in sent.text.lower():
        return finished("Inte aktuell hos SSSB", "SSSB säger att du inte är behörig.", "not_eligible")
    if sent.status_code >= 400:
        return paused("site_changed", "SSSB tog inte emot anmälan", "Försöket är pausat.")
    return finished("Intresseanmälan skickad till SSSB", "Ansökan är skickad hos SSSB.", "applied")


def apply(client: httpx.Client, secret: dict, payload: dict, guard: SiteGuard | None = None) -> StepResult:
    if secret.get("cookie") and not secret.get("password"):
        return _interest(client, payload, guard, cookie=str(secret.get("cookie")))
    signed = login(client, secret, guard)
    if not signed.ok:
        return signed
    return _interest(client, payload, guard)


def keepalive(client: httpx.Client, secret: dict, guard: SiteGuard | None = None) -> StepResult:
    """WordPress login, then a read-only GET of lediga bostäder. No interest form."""
    signed = login(client, secret, guard, keepalive=True)
    if not signed.ok:
        return signed
    try:
        page = request(client, "GET", ORIGIN + "/lediga-bostader/", guard, follow_redirects=False)
    except RobotsBlocked:
        return paused("captcha", "SSSB vill att du tar över", "Robots.txt spärrar sidan. Inget mer skickades.")
    except httpx.TransportError:
        return paused("unreachable", "Vi når inte SSSB just nu", "Vi försöker igen senare.")
    if page.status_code >= 500:
        return paused("unreachable", "Vi når inte SSSB just nu", "Vi försöker igen senare.")
    if page.status_code == 429:
        return paused("rate_limited", "SSSB vill att du tar över", "SSSB ber oss vänta. Vi försöker inte igen nu.")
    if captcha(page.status_code, page.text):
        return paused("captcha", "SSSB vill att du tar över", "SSSB visar en kontroll. Vi försöker inte igen.")
    if page.status_code in (401, 403) or "wp-login" in (page.headers.get("location") or ""):
        return paused("session_expired", "Inloggningen hos SSSB har gått ut", "Logga in en gång till.")
    lowered = (signed.body + " " + page.text).lower()
    if "parkerad" in lowered or "parkera kontot" in lowered or ("medlemskap" in lowered and ("saknas" in lowered or "upphört" in lowered)):
        return paused(
            "parked",
            "SSSB behöver ditt medlemskap",
            "Köplatsen hos SSSB följer medlemskapet. Parkera kontot eller visa att du studerar. Blixtbo gör inte det åt dig.",
        )
    return finished("SSSB är kollat", "Inloggningen hos SSSB fungerar.", "queue_ok")


def renew(client: httpx.Client, secret: dict, payload: dict, guard: SiteGuard | None = None) -> StepResult:
    return login(client, secret, guard)


def session(client: httpx.Client, cookie: str, kind: str, payload: dict, guard: SiteGuard | None = None) -> StepResult:
    if kind == "apply":
        return _interest(client, payload, guard, cookie=cookie)
    try:
        page = request(client, "GET", ORIGIN + "/lediga-bostader/", guard, headers=_headers(cookie), follow_redirects=False)
    except RobotsBlocked:
        return paused("captcha", "SSSB tillåter inte anropet", "Inget skickades.")
    if page.status_code in (401, 403) or "wp-login" in (page.headers.get("location") or ""):
        return paused("session_expired", "Inloggningen hos SSSB har gått ut", "Logga in en gång till.")
    return finished("SSSB är kopplat", "Sessionen fungerar.", "logged_in")


# GB-62: the public list of free flats, the same JSONP call SSSB's own "Lediga bostäder" page makes.
LIST_URL = WIDGETS + "?callback=blixtbo&widgets%5B%5D=objektlistabilder%40lagenheter"
LIST_KEY = "objektlistabilder@lagenheter"


def _digits(value) -> int:
    text = re.sub(r"[^0-9]", "", str(value or "").split(",")[0])
    return int(text) if text else 0


def _refid(row: dict) -> str:
    if row.get("refid"):
        return str(row["refid"])
    match = re.search(r"refid=([A-Za-z0-9]+)", str(row.get("detaljUrl") or ""))
    return match.group(1) if match else ""


def parse_widgets(text: str) -> list[dict]:
    import json

    raw = text.strip()
    if raw.startswith("{") or raw.startswith("["):
        data = json.loads(raw)
    else:
        match = re.search(r"\((\{.*\})\)\s*;?\s*$", raw, flags=re.S)
        if not match:
            return []
        data = json.loads(match.group(1))
    if isinstance(data, dict) and isinstance(data.get("data"), dict) and isinstance(data["data"].get(LIST_KEY), list):
        rows = data["data"][LIST_KEY]
    else:
        rows = data.get("lagenheter") if isinstance(data, dict) else data
    found = []
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        refid = _refid(row)
        if not refid:
            continue
        # refid changes on every fetch (session-bound); objektNr (e.g. 3622-9905-002) is the flat's own number.
        stable = re.sub(r"[^0-9A-Za-z-]", "", str(row.get("objektNr") or "")) or refid
        item = {
            "id": f"sssb-{stable}",
            "source_id": "sssb",
            "refid": refid,
            "address": str(row.get("adress") or row.get("address") or "Studentbostad").split(" / ")[0].strip(),
            "area": str(row.get("omrade") or ""),
            "city": str(row.get("stad") or row.get("ort") or "Stockholm"),
            "rent": _digits(row.get("hyra")),
            "sqm": _digits(row.get("yta")),
            "rooms": max(1, _digits(str(row.get("typ") or row.get("rum") or "1").split(" ")[0])),
            "landlord": "SSSB",
            "url": f"{ORIGIN}/lediga-bostader/lagenhet/?refid={refid}",
            "move_in": str(row.get("inflyttningDatum") or "").strip(),
            "housing_type": str(row.get("typOvergripande") or row.get("typ") or "").strip(),
            "special": ["student"],
            "contract": "tillsvidare",
            "queue_type": "kotid",
            "queue": "SSSB:s kö (kreditdagar)",
        }
        if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(row.get("publiceratDatum") or "")):
            item["published_at"] = str(row["publiceratDatum"])
        if row.get("vaning") not in (None, ""):
            item["floor"] = _digits(row.get("vaning"))
        photos = [str(p.get("url")) for p in (row.get("bilder") or []) if isinstance(p, dict) and p.get("url")]
        if isinstance(row.get("bild"), dict) and row["bild"].get("url"):
            photos.insert(0, str(row["bild"]["url"]))
        item["photos"] = ["https:" + p if p.startswith("//") else p for p in photos]
        features = [str(e.get("beskrivningKort") or "").strip() for e in (row.get("egenskaper") or []) if isinstance(e, dict)]
        item["features"] = [f for f in features if f]
        if str(row.get("hiss") or "").lower() == "ja":
            item["amenities"] = ["elevator"]
        found.append(item)
    return found

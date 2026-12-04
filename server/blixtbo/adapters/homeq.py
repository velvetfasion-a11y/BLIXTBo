"""HomeQ JSON API. Endpoints and the login fields live here."""

import uuid

import httpx

from blixtbo.adapters.common import captcha, log_step, photo_urls, request
from blixtbo.guard import RobotsBlocked, SiteGuard
from blixtbo.steps import StepResult, finished, paused

API = "https://api.homeq.se"
LOGIN = "/api/v1/user/profile/login"
VERIFY = "/api/v1/user/token/verify/"
SIGNUP = "/api/v1/user/profile"
APPLY = "/api/v4/applications"
APPLICATIONS = "/api/v4/applications"
SEARCH = "/api/v3/search"
OBJECT = "/api/v1/object/{id}"

# DOM fallback, used only if LANDLORD_BROWSER=1 and the JSON call says the page changed.
USER_SEL = "#signin-email-input"
PASS_SEL = 'input[type=password][aria-label="Lösenord"]'
SUBMIT_SEL = "button:has-text('Fortsätt')"
SIGNUP_EMAIL_SEL = "[data-testid=signupEmailInput]"

ERRORS = {
    "UnexpectedError": ("not_eligible", "HomeQ svarade med ett oväntat fel. Försöket är stoppat."),
    "GroupReachedApplyLimit": ("not_eligible", "Gruppen har nått sin gräns för intresseanmälningar hos HomeQ."),
    "GroupLocked": ("not_eligible", "Gruppen är låst hos HomeQ. Intresseanmälan gick inte att skicka."),
    "IllegalAds": ("not_eligible", "Annonsen är inte öppen för intresseanmälan hos HomeQ."),
    "IncompleteProfile": ("needs_profile", "Fyll i profilen hos HomeQ."),
    "MissingOccupation": ("needs_profile", "Fyll i profilen hos HomeQ. Sysselsättning saknas."),
    "ProjectNotActive": ("not_eligible", "Projektet är inte aktivt hos HomeQ."),
    "AlreadyApplied": ("already_applied", "Du har redan anmält intresse hos HomeQ."),
    "RestrictedForStudents": ("not_eligible", "Annonsen är bara för studenter."),
    "RestrictedForSeniors": ("not_eligible", "Annonsen är bara för seniorer."),
    "RestrictedForYouths": ("not_eligible", "Annonsen är bara för ungdomar."),
    "InactiveAd": ("not_eligible", "Annonsen är inte längre aktiv hos HomeQ."),
    "CoApplicantNotLandlordQueueMember": ("not_eligible", "Medsökande finns inte i hyresvärdens kö."),
    "PendingFellowConnection": ("needs_profile", "En medsökande behöver godkänna kopplingen hos HomeQ."),
}

RESTRICTED = {
    "student": ("not_eligible", "Annonsen är bara för studenter."),
    "senior": ("not_eligible", "Annonsen är bara för seniorer."),
    "youth": ("not_eligible", "Annonsen är bara för ungdomar."),
    "applied": ("already_applied", "Du har redan anmält intresse hos HomeQ."),
    "inactive": ("not_eligible", "Annonsen är inte längre aktiv hos HomeQ."),
}


# The same headers HomeQ's own web app sends. One stable desktop Chrome, Swedish locale.
BROWSER_HEADERS = {
    "Accept": "application/json",
    "Accept-Language": "sv-SE,sv;q=0.9,en;q=0.8",
    "Origin": "https://www.homeq.se",
    "Referer": "https://www.homeq.se/",
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
}
SIGNUP_URL = "https://www.homeq.se/login"
EMAIL_CODE = "/api/v1/user/email/code_verify/{code}"


def _headers(token: str | None = None) -> dict[str, str]:
    headers = dict(BROWSER_HEADERS)
    if token:
        headers["Authorization"] = f"JWT {token}"
    return headers


def _json(response: httpx.Response) -> dict:
    try:
        data = response.json()
    except Exception:
        return {}
    return data if isinstance(data, dict) else {}


def _token_from(data: dict) -> str:
    """HomeQ returns the JWT at user_info.token (login and signup). Older shapes kept."""
    for holder in (data, data.get("data") if isinstance(data.get("data"), dict) else None):
        if not isinstance(holder, dict):
            continue
        if isinstance(holder.get("token"), str) and holder["token"]:
            return holder["token"]
        info = holder.get("user_info")
        if isinstance(info, dict) and isinstance(info.get("token"), str) and info["token"]:
            return info["token"]
    return ""


def _has_flags(data: dict) -> bool:
    info = data.get("data") if isinstance(data.get("data"), dict) else data
    user = info.get("user_info") if isinstance(info, dict) else None
    return isinstance(user, dict) and "has_verified_email" in user and "has_kyc_verified" in user


def _challenge(response: httpx.Response) -> bool:
    """A real bot check is an HTML page (Cloudflare, reCAPTCHA...). A JSON error is HomeQ talking."""
    content_type = response.headers.get("content-type", "")
    if "json" in content_type and _json(response):
        return False
    return captcha(response.status_code, response.text) and (response.status_code == 403 or "<" in response.text[:200] or "captcha" in response.text.lower())


def _error_code(response: httpx.Response) -> str:
    return str(_json(response).get("error") or "")


def _rate_limited(response: httpx.Response) -> bool:
    return response.status_code == 429 or _error_code(response) == "RateLimited"


def _rate_pause() -> StepResult:
    return paused("rate_limited", "HomeQ ber oss vänta", "HomeQ har spärrat nya försök en stund (ungefär 20 minuter). Inget skickas om automatiskt. Försök igen senare.")


def _captcha_pause() -> StepResult:
    return paused("captcha", "HomeQ vill att du tar över", "HomeQ visade en robotkontroll. Vi löser den inte åt dig. Gör steget själv hos HomeQ, sedan kopplar du kontot här.")


def _flags(data: dict) -> tuple[bool, bool]:
    info = data.get("data") if isinstance(data.get("data"), dict) else data
    user = info.get("user_info") if isinstance(info, dict) else None
    if not isinstance(user, dict):
        user = info if isinstance(info, dict) else {}
    return bool(user.get("has_verified_email")), bool(user.get("has_kyc_verified"))


def _verification(email_ok: bool, kyc_ok: bool) -> StepResult | None:
    if email_ok and kyc_ok:
        return None
    parts = []
    if not email_ok:
        parts.append("Bekräfta e-posten från HomeQ.")
    if not kyc_ok:
        parts.append("Verifiera dig med BankID hos HomeQ.")
    code = "needs_email" if not email_ok else "needs_identity"
    title = "Bekräfta e-posten från HomeQ" if not email_ok else "Verifiera dig med BankID hos HomeQ"
    if not email_ok:
        parts[0] = "Bekräfta e-posten från HomeQ: skriv in den sexsiffriga koden från mejlet."
    return paused(code, title, " ".join(parts) + " Blixtbo ser inte ditt BankID.")


def _map_error(response: httpx.Response) -> StepResult | None:
    if _challenge(response):
        return paused("captcha", "HomeQ vill att du tar över", "HomeQ visar en kontroll eller captcha. Vi försöker inte igen.")
    if response.status_code in (401,):
        return paused("session_expired", "Inloggningen hos HomeQ har gått ut", "Logga in en gång till hos HomeQ.")
    data = _json(response)
    if response.status_code == 412 or data.get("error") == "RestrictedAds":
        reasons: list[str] = []
        extra = data.get("extra") if isinstance(data.get("extra"), dict) else {}
        for row in extra.get("restricted") or []:
            if isinstance(row, list) and row:
                reasons.append(str(row[-1]).lower())
            elif isinstance(row, str):
                reasons.append(row.lower())
        for reason in reasons:
            if reason in RESTRICTED:
                code, text = RESTRICTED[reason]
                if code == "already_applied":
                    return finished("Redan anmält hos HomeQ", text, "already_applied")
                return finished("Inte aktuell hos HomeQ", text, "not_eligible")
        return finished("Inte aktuell hos HomeQ", "HomeQ släpper inte igenom den här annonsen.", "not_eligible")
    code = str(data.get("error") or "")
    if code in ERRORS:
        mapped, text = ERRORS[code]
        if mapped == "needs_profile":
            return paused("needs_profile", "Fyll i profilen hos HomeQ", text)
        if mapped == "already_applied":
            return finished("Redan anmält hos HomeQ", text, "already_applied")
        return finished("Inte aktuell hos HomeQ", text, "not_eligible")
    if response.status_code >= 400:
        return paused("site_changed", "HomeQ har ändrat svaret", "HomeQ svarade på ett sätt vi inte känner igen. Försöket är pausat.")
    return None


def email_registered(client: httpx.Client, email: str, guard: SiteGuard | None = None) -> bool | None:
    """HomeQ's own public check (the one homeq.se runs when you type your email):
    412 EmailInUse = an account exists, 200 {} = no account. None = we could not tell."""
    try:
        response = request(client, "GET", API + SIGNUP, guard, params={"email": email}, headers=_headers())
    except Exception:
        return None
    if _error_code(response) == "EmailInUse":
        return True
    if response.status_code == 200 and not _json(response).get("error"):
        return False
    return None


def _exists(email: str) -> StepResult:
    return paused(
        "account_exists",
        "Du har redan ett konto hos HomeQ",
        f"HomeQ har redan ett konto med {email}. Logga in med ditt HomeQ-lösenord här. Minns du det inte: tryck Glömt lösenord på homeq.se/login, välj ett nytt och skriv in det här. Inget nytt konto skapades.",
    )


def _no_account(email: str) -> StepResult:
    return paused(
        "no_account",
        "Det finns inget konto hos HomeQ med den e-posten",
        f"HomeQ känner inte till {email}. Skapa ett nytt konto med den, eller skriv e-posten du registrerade dig med.",
    )


def _token_only(secret: dict) -> bool:
    """GB-57: a session from the live login at homeq.se. There is no password; the token is all we have."""
    return bool(secret.get("token")) and not secret.get("password")


def login(client: httpx.Client, secret: dict, guard: SiteGuard | None = None) -> StepResult:
    if _token_only(secret):
        return _after_token(client, str(secret["token"]), guard)
    try:
        response = request(
            client,
            "POST",
            API + LOGIN,
            guard,
            json={"email": secret.get("username"), "password": secret.get("password")},
            headers=_headers(),
        )
    except RobotsBlocked:
        return paused("captcha", "HomeQ tillåter inte anropet", "Robots.txt spärrar inloggningen. Inget skickades.")
    if _challenge(response):
        return _captcha_pause()
    if _rate_limited(response):
        return _rate_pause()
    data = _json(response)
    token = _token_from(data) if response.status_code < 400 else ""
    if response.status_code >= 400 or not token:
        log_step("homeq.login", response)
        if response.status_code in (400, 401, 403, 404) or classify_login(response) == "password_changed":
            # HomeQ says the same thing for "no such account" and "wrong password". Ask HomeQ which one it is.
            email = str(secret.get("username") or "").strip()
            known = email_registered(client, email, guard) if email else None
            if known is False:
                return _no_account(email)
            if known is True:
                return paused("password_changed", "Lösenordet hos HomeQ stämmer inte", f"HomeQ har ett konto med {email}, men lösenordet stämmer inte. Skriv in rätt lösenord, eller återställ det hos HomeQ.")
            return paused("password_changed", "E-post eller lösenord stämmer inte hos HomeQ", "HomeQ godkände inte e-post och lösenord. Kontrollera båda, eller återställ lösenordet hos HomeQ.")
        if response.status_code >= 500:
            return paused("unreachable", "Vi når inte HomeQ just nu", "HomeQ svarade inte. Försök igen om en stund.")
        return paused("site_changed", "HomeQ har ändrat inloggningen", f"HomeQ svarade på ett sätt vi inte känner igen (HTTP {response.status_code}). Försöket är pausat.")
    secret["token"] = token
    secret.setdefault("device_id", str(uuid.uuid4()))
    if _has_flags(data):
        waiting = _verification(*_flags(data))
        if waiting:
            return waiting
        return finished("HomeQ är kopplat", "E-post och identitet är bekräftade hos HomeQ.", "logged_in")
    return _after_token(client, token, guard)


def classify_login(response: httpx.Response) -> str | None:
    from blixtbo.adapters.common import classify_html

    text = response.text.lower()
    if response.status_code in (400, 401) or "fel lösenord" in text or "wrong password" in text:
        return "password_changed"
    return classify_html(response.status_code, response.text)


def _verify(client: httpx.Client, token: str, guard: SiteGuard | None) -> httpx.Response:
    """HomeQ's web app checks a token with POST {token}."""
    return request(client, "POST", API + VERIFY, guard, json={"token": token}, headers=_headers(token))


def _after_token(client: httpx.Client, token: str, guard: SiteGuard | None) -> StepResult:
    try:
        checked = _verify(client, token, guard)
    except RobotsBlocked:
        return paused("captcha", "HomeQ tillåter inte anropet", "Robots.txt spärrar kontrollen. Inget mer skickades.")
    if _challenge(checked):
        return _captcha_pause()
    if checked.status_code in (401, 403):
        return paused("session_expired", "Inloggningen hos HomeQ har gått ut", "Logga in en gång till hos HomeQ.")
    waiting = _verification(*_flags(_json(checked)))
    if waiting:
        return waiting
    return finished("HomeQ är kopplat", "E-post och identitet är bekräftade hos HomeQ.", "logged_in")


def keepalive(client: httpx.Client, secret: dict, guard: SiteGuard | None = None) -> StepResult:
    """Login and token check only. No applications list and no apply."""
    if _token_only(secret):
        try:
            return _after_token(client, str(secret["token"]), guard)
        except httpx.TransportError:
            return paused("unreachable", "Vi når inte HomeQ just nu", "Vi försöker igen senare.")
    try:
        response = request(
            client,
            "POST",
            API + LOGIN,
            guard,
            json={"email": secret.get("username"), "password": secret.get("password")},
            headers=_headers(),
        )
    except RobotsBlocked:
        return paused("captcha", "HomeQ vill att du tar över", "Robots.txt spärrar inloggningen. Inget skickades.")
    except httpx.TransportError:
        return paused("unreachable", "Vi når inte HomeQ just nu", "Vi försöker igen senare.")
    if response.status_code >= 500:
        return paused("unreachable", "Vi når inte HomeQ just nu", "Vi försöker igen senare.")
    if response.status_code == 429:
        return paused("rate_limited", "HomeQ vill att du tar över", "HomeQ ber oss vänta. Vi försöker inte igen nu.")
    if _challenge(response):
        return paused("captcha", "HomeQ vill att du tar över", "HomeQ visar en kontroll eller captcha. Vi försöker inte igen.")
    if _rate_limited(response):
        return paused("rate_limited", "HomeQ vill att du tar över", "HomeQ ber oss vänta. Vi försöker inte igen nu.")
    data = _json(response)
    token = _token_from(data) if response.status_code < 400 else ""
    if response.status_code >= 400 or not token:
        kind = classify_login(response)
        if kind == "captcha":
            return paused("captcha", "HomeQ vill att du tar över", "HomeQ visar en kontroll eller captcha. Vi försöker inte igen.")
        if kind == "password_changed" or response.status_code in (400, 401):
            return paused("password_changed", "Lösenordet hos HomeQ stämmer inte", "Kontrollera e-post och lösenord och spara dem igen.")
        if kind == "session_expired":
            return paused("session_expired", "Inloggningen hos HomeQ har gått ut", "Logga in en gång till hos HomeQ.")
        return paused("site_changed", "HomeQ har ändrat inloggningen", "HomeQ tog inte emot inloggningen. Försöket är pausat.")
    if _has_flags(data):
        waiting = _verification(*_flags(data))
        if waiting:
            return waiting
        return finished("HomeQ är kollat", "Inloggningen hos HomeQ fungerar.", "queue_ok")
    try:
        checked = _verify(client, token, guard)
    except RobotsBlocked:
        return paused("captcha", "HomeQ vill att du tar över", "Robots.txt spärrar kontrollen. Inget mer skickades.")
    except httpx.TransportError:
        return paused("unreachable", "Vi når inte HomeQ just nu", "Vi försöker igen senare.")
    if checked.status_code >= 500:
        return paused("unreachable", "Vi når inte HomeQ just nu", "Vi försöker igen senare.")
    if checked.status_code == 429:
        return paused("rate_limited", "HomeQ vill att du tar över", "HomeQ ber oss vänta. Vi försöker inte igen nu.")
    if _challenge(checked):
        return paused("captcha", "HomeQ vill att du tar över", "HomeQ visar en kontroll eller captcha. Vi försöker inte igen.")
    if checked.status_code in (401, 403):
        return paused("session_expired", "Inloggningen hos HomeQ har gått ut", "Logga in en gång till hos HomeQ.")
    waiting = _verification(*_flags(_json(checked)))
    if waiting:
        return waiting
    return finished("HomeQ är kollat", "Inloggningen hos HomeQ fungerar.", "queue_ok")


NOT_CREATED = frozenset({"account_exists", "weak_password", "captcha", "rate_limited", "site_changed", "unreachable"})


def create(client: httpx.Client, username: str, password: str, guard: SiteGuard | None = None, secret: dict | None = None) -> StepResult:
    """Sign up exactly like homeq.se: POST {email, password}. The JWT comes back at user_info.token.

    `secret` (if given) receives token and device_id so the job can save them.
    """
    body = {"email": username, "password": password}
    # GB-53b: ask HomeQ's own public check first, so an existing account is never "created" again.
    if email_registered(client, username, guard) is True:
        return _exists(username)
    try:
        response = request(client, "POST", API + SIGNUP, guard, json=body, headers=_headers())
    except RobotsBlocked:
        return paused("captcha", "HomeQ tillåter inte anropet", "Robots.txt spärrar registreringen. Inget skickades.")
    except httpx.TransportError:
        return paused("unreachable", "Vi når inte HomeQ just nu", "Kontot skapades inte. Försök igen om en stund.")
    if _challenge(response):
        return _captcha_pause()
    if _rate_limited(response):
        return paused("rate_limited", "HomeQ ber oss vänta", "HomeQ spärrar nya kontoförsök en stund. Kontot skapades inte. Försök igen om 20 minuter.")
    code = _error_code(response)
    if code == "EmailInUse" or response.status_code == 409:
        return _exists(username)
    if code == "PasswordValidationError":
        return paused("weak_password", "HomeQ vill ha ett starkare lösenord", "Välj ett längre lösenord med stor bokstav, siffra och tecken. Kontot skapades inte.")
    if response.status_code >= 500:
        log_step("homeq.create", response)
        return paused("unreachable", "Vi når inte HomeQ just nu", "Kontot skapades inte. Försök igen om en stund.")
    if response.status_code >= 400:
        log_step("homeq.create", response)
        return paused("site_changed", "HomeQ har ändrat registreringen", f"HomeQ svarade {code or 'HTTP ' + str(response.status_code)}. Kontot skapades inte.")
    data = _json(response)
    holder = secret if secret is not None else {}
    holder.update({"username": username, "password": password})
    holder.setdefault("device_id", str(uuid.uuid4()))
    token = _token_from(data)
    if not token:
        # Account exists now. Get a token the normal way.
        result = login(client, holder, guard)
        if result.error == "password_changed":
            return paused("site_changed", "Kontot skapades men inloggningen svarade konstigt", "Kontot hos HomeQ finns. Logga in med lösenordet du valde.")
        return result
    holder["token"] = token
    if _has_flags(data):
        waiting = _verification(*_flags(data))
        return waiting or finished("Konto skapat hos HomeQ", "Kontot hos HomeQ är skapat och kopplat.", "logged_in")
    return _after_token(client, token, guard)


def verify_email(client: httpx.Client, secret: dict, code: str, guard: SiteGuard | None = None) -> StepResult:
    """The six-digit code HomeQ mails after signup. Same call as homeq.se makes."""
    code = "".join(ch for ch in str(code) if ch.isdigit())
    if not 4 <= len(code) <= 8:
        return paused("needs_email", "Koden ser fel ut", "Skriv de sex siffrorna från mejlet från HomeQ.")
    token = str(secret.get("token") or "")
    if not token:
        signed = login(client, secret, guard)
        token = str(secret.get("token") or "")
        if not token:
            return signed
    try:
        response = request(client, "GET", API + EMAIL_CODE.format(code=code), guard, headers=_headers(token))
    except RobotsBlocked:
        return paused("captcha", "HomeQ tillåter inte anropet", "Robots.txt spärrar kontrollen. Inget skickades.")
    except httpx.TransportError:
        return paused("unreachable", "Vi når inte HomeQ just nu", "Koden skickades inte. Försök igen om en stund.")
    if _challenge(response):
        return _captcha_pause()
    if response.status_code == 401:
        secret.pop("token", None)
        signed = login(client, secret, guard)
        if not secret.get("token"):
            return signed
        return verify_email(client, secret, code, guard)
    if response.status_code >= 400:
        log_step("homeq.email_code", response)
        return paused("needs_email", "Koden stämmer inte", "HomeQ godkände inte koden. Kontrollera det senaste mejlet från HomeQ och försök igen.")
    return _after_token(client, str(secret.get("token") or token), guard)


def apply(client: httpx.Client, secret: dict, payload: dict, guard: SiteGuard | None = None) -> StepResult:
    signed = login(client, secret, guard)
    if not signed.ok:
        return signed
    object_id = payload.get("object_ad_id")
    if object_id in (None, ""):
        return paused("site_changed", "Annonsens id saknas", "HomeQ-annonsen saknar objectAdId. Inget skickades.")
    body = {
        "entity": {"id": int(object_id), "type": "listing"},
        "homeq_tracking": {"container": "blixtbo", "details": "listing", "position": 0, "source": "blixtbo"},
        "utm": {},
        "device": {"id": secret.get("device_id") or str(uuid.uuid4()), "name": ""},
    }
    try:
        response = request(client, "POST", API + APPLY, guard, json=body, headers=_headers(str(secret.get("token") or "")))
    except RobotsBlocked:
        return paused("captcha", "HomeQ tillåter inte anropet", "Robots.txt spärrar intresseanmälan. Inget skickades.")
    mapped = _map_error(response)
    if mapped:
        return mapped
    return finished("Intresseanmälan skickad till HomeQ", "Ansökan är skickad hos HomeQ.", "applied")


def renew(client: httpx.Client, secret: dict, payload: dict, guard: SiteGuard | None = None) -> StepResult:
    token = str(secret.get("token") or "")
    if token:
        try:
            checked = _verify(client, token, guard)
        except RobotsBlocked:
            return paused("captcha", "HomeQ tillåter inte anropet", "Robots.txt spärrar kontrollen.")
        if checked.status_code == 200 and not captcha(checked.status_code, checked.text):
            waiting = _verification(*_flags(_json(checked)))
            if waiting:
                return waiting
            request(client, "GET", API + APPLICATIONS, guard, headers=_headers(token))
            return finished("HomeQ är kollat", "Sessionen hos HomeQ fungerar. Det finns ingen kö att förnya.", "logged_in")
    return login(client, secret, guard)


def search_body(filters: dict) -> dict:
    """GB-62: the public feed asks for every listing HomeQ publishes (all of Sweden, one request).
    A filter with a city still narrows to 50 km around it."""
    body: dict = {"exclude_reserved": True, "amount": SEARCH_AMOUNT}
    areas = " ".join(filters.get("areas") or []).lower()
    center = None
    if "göteborg" in areas or "goteborg" in areas:
        center = (57.7089, 11.9746)
    elif "malmö" in areas or "malmo" in areas:
        center = (55.6050, 13.0038)
    elif "uppsala" in areas:
        center = (59.8586, 17.6389)
    elif "stockholm" in areas:
        center = (59.3293, 18.0686)
    if center:
        body["geo_radius"] = {"latitude": center[0], "longitude": center[1], "radius": "50km"}
    return body


# HomeQ's own search answers with up to this many rows in one call (about 6 600 listed in Dec 2026).
# Above 10 000 it answers {} (checked 3 Dec 2026); public_listings falls back to FALLBACK_AMOUNT.
SEARCH_AMOUNT = 10000
FALLBACK_AMOUNT = 3000
OBJECT = "/api/v1/object/{object_id}"
PROJECT = "/api/v1/projects/{project_id}"


def _range(values) -> tuple[int, int] | None:
    if not isinstance(values, (list, tuple)) or not values:
        return None
    nums = [_num(v) for v in values if _num(v) > 0]
    if not nums:
        return None
    return min(nums), max(nums)


def parse_object(data: dict) -> dict:
    """Floor, publish date, rent and size from HomeQ's public object page data (GET /api/v1/object/{id})."""
    ad = data.get("object_ad") if isinstance(data, dict) and isinstance(data.get("object_ad"), dict) else (data if isinstance(data, dict) else {})
    out: dict = {}
    floor = ad.get("floor")
    if floor is not None and str(floor).strip() != "":
        try:
            out["floor"] = int(float(floor))
        except (TypeError, ValueError):
            pass
    published = str(ad.get("republish_date") or ad.get("date_publish") or "").strip()
    if published and not published.startswith("1970-"):
        out["published_at"] = published[:10]
    if _num(ad.get("rent")) > 0:
        out["rent"] = _num(ad.get("rent"))
    if _num(ad.get("area")) > 0:
        out["sqm"] = _num(ad.get("area"))
    return out


def parse_project(data: dict) -> dict:
    """Ranges for a HomeQ new-build project (several flats in one ad), from GET /api/v1/projects/{id}."""
    if not isinstance(data, dict):
        return {}
    out: dict = {}
    published = str(data.get("republish_date") or data.get("publish_date") or "").strip()
    if published and not published.startswith("1970-"):
        out["published_at"] = published[:10]
    info = data.get("range_information") if isinstance(data.get("range_information"), dict) else {}
    rent = _range(info.get("rent"))
    if rent:
        out["rent"], out["rent_max"] = rent
    area = _range(info.get("area"))
    if area:
        out["sqm"], out["sqm_max"] = area
    floors = info.get("floor")
    if isinstance(floors, (list, tuple)) and len(floors) == 2 and floors[0] == floors[1] and floors[0] is not None:
        out["floor"] = _num(floors[0])
    return out


def parse_search(data: dict) -> list[dict]:
    rows = data.get("results") or data.get("objects") or data.get("hits") or []
    if isinstance(data.get("object_ad"), dict):
        rows = [data["object_ad"]]
    found = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        ad = row.get("object_ad") if isinstance(row.get("object_ad"), dict) else row
        object_id = ad.get("id") or ad.get("object_ad_id") or row.get("id")
        if object_id in (None, ""):
            continue
        is_project = str(ad.get("type") or row.get("type") or "") == "project"
        area_val = ad.get("area")
        sqm = _num(ad.get("area_size") or ad.get("square_meters") or ad.get("sqm"))
        neighborhood = ad.get("district") or ad.get("neighborhood") or ""
        if isinstance(area_val, (int, float)) and not isinstance(area_val, bool):
            sqm = sqm or int(area_val)
        elif area_val:
            neighborhood = neighborhood or area_val
        uri = str(ad.get("uri") or "")
        if uri.startswith("https://"):
            url = uri
        elif uri.startswith("/"):
            url = "https://www.homeq.se" + uri
        else:
            url = f"https://www.homeq.se/lagenhet/{object_id}"
        item = {
            "id": f"homeq-{'p' if is_project else ''}{object_id}",
            "source_id": "homeq",
            "object_ad_id": "" if is_project else str(object_id),
            "address": str(ad.get("street") or ad.get("address") or ad.get("title") or "Bostad").strip(),
            "area": str(neighborhood or ""),
            "city": str(ad.get("city") or ad.get("municipality") or "").strip(),
            "rent": _num(ad.get("rent")),
            "sqm": sqm,
            "rooms": _num(ad.get("rooms") or ad.get("room_count")),
            "landlord": str(ad.get("landlord_company") or "HomeQ"),
            "url": url,
            "photos": photo_urls(ad.get("images"), ad.get("image"), ad.get("image_url")),
            "move_in": str(ad.get("date_access") or ad.get("access_date") or "").strip(),
            "published_at": str(ad.get("published_at") or ad.get("publish_date") or ad.get("created_at") or "").strip(),
            "deadline_at": str(ad.get("application_until") or ad.get("deadline") or ad.get("end_date") or "").strip(),
        }
        if ad.get("floor") is not None and ad.get("floor") != "":
            item["floor"] = _num(ad.get("floor"))
        if is_project:
            # GB-62: a project is several flats in one ad. Show the real range; the person applies on HomeQ's own page.
            item["project_id"] = str(object_id)
            item["manual_apply"] = True
            rent = _range(ad.get("rent_range"))
            if rent:
                item["rent"], item["rent_max"] = rent
            count = _num(ad.get("active_ads"))
            item["features"] = ["Nyproduktion", f"{count} lägenheter" if count > 1 else "1 lägenhet"]
        if str(item["move_in"]).startswith("1970-"):
            item["move_in"] = ""  # epoch placeholder, not a date
        where = ad.get("location") if isinstance(ad.get("location"), dict) else {}
        point = _point(where.get("lat"), where.get("lon"))
        if point:
            item["lat"], item["lon"] = point
        if ad.get("municipality"):
            item["municipality"] = str(ad["municipality"])
        if ad.get("county"):
            item["county"] = str(ad["county"])
        audience = ad.get("audience")
        groups = {str(a).lower() for a in (audience if isinstance(audience, list) else [audience])}
        special = [name for key, name in (("student", "student"), ("senior", "senior"), ("youth", "youth")) if key in groups]
        short = bool(ad.get("is_short_lease"))
        if short:
            special.append("short")
            item["features"] = [*item.get("features", []), "Korttid"]
        item["special"] = special
        item["contract"] = "korttid" if short else "tillsvidare"
        item["queue_type"] = "kopoang"
        found.append(item)
    return found


def _point(lat, lon) -> tuple[float, float] | None:
    try:
        la, lo = float(lat), float(lon)
    except (TypeError, ValueError):
        return None
    if not (55.0 <= la <= 69.5 and 10.0 <= lo <= 24.5):
        return None
    return round(la, 5), round(lo, 5)


def _num(value) -> int:
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return 0

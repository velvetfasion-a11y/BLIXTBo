"""Which landlord pages the live login may open, and how a finished login is recognised.

The user logs in on the landlord's own page, in a browser that runs on our server and is streamed
to them. Only the landlord's own domains can be opened in the main window. BankID is never started
here: for a landlord that only offers BankID the user logs in with the Blixtbo app on their own device.
"""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit


@dataclass(frozen=True)
class LiveSite:
    id: str
    name: str
    login_url: str
    signup_url: str
    domains: tuple[str, ...]
    capture: str = "cookie"  # "cookie": the landlord session cookies. "token": HomeQ's JWT.
    # A path containing one of these is a login or sign-up page, never a logged-in page.
    guest_paths: tuple[str, ...] = ("login", "logga-in", "bankid", "registre", "skapa-konto", "glomt")


LIVE_SITES: dict[str, LiveSite] = {
    site.id: site
    for site in (
        LiveSite("homeq", "HomeQ", "https://www.homeq.se/login", "https://www.homeq.se/login", ("homeq.se",), capture="token"),
        LiveSite(
            "wahlin",
            "Wåhlin",
            "https://minasidor.wahlinfastigheter.se/Account/Login?returnUrl=",
            "https://minasidor.wahlinfastigheter.se/mina-sidor/registrering-sokande",
            ("wahlinfastigheter.se",),
        ),
        LiveSite(
            "heimstaden",
            "Heimstaden",
            "https://mitt.heimstaden.com/Account/Login?returnUrl=",
            "https://mitt.heimstaden.com/mina-sidor/registrering-sokande",
            ("heimstaden.com",),
        ),
        LiveSite(
            "victoriahem",
            "Victoriahem",
            "https://minasidor.victoriahem.se/Account/Login?returnUrl=",
            "https://minasidor.victoriahem.se/mina-sidor/registrering-sokande",
            ("victoriahem.se", "hembla.se"),
        ),
        LiveSite(
            "stena",
            "Stena Fastigheter",
            "https://minasidor.stenafastigheter.se/login/",
            "https://minasidor.stenafastigheter.se/skapa-konto/",
            ("stenafastigheter.se",),
        ),
        LiveSite(
            "rikshem",
            "Rikshem",
            "https://minasidor.rikshem.se/mina-sidor/logga-in/",
            "https://minasidor.rikshem.se/mina-sidor/logga-in/",
            ("rikshem.se",),
        ),
        LiveSite(
            "sssb",
            "SSSB",
            "https://minasidor.sssb.se/login/",
            "https://minasidor.sssb.se/login/registrering/registrering-kontakt/",
            ("sssb.se",),
        ),
        LiveSite(
            "uppsala",
            "Uppsala Bostadsförmedling",
            "https://www.bostad.uppsala.se/mypages/app/login",
            "https://www.bostad.uppsala.se/mypages/app/registrationselection",
            ("uppsala.se",),
            guest_paths=("login", "bankid", "registr", "glomt"),
        ),
    )
}
LIVE_SITES["hembla"] = LIVE_SITES["victoriahem"]

# Qasa is never automated. Bostadsförmedlingen is BankID only: our server must not hold a BankID session.
NEVER_LIVE = ("qasa", "bostadsformedlingen", "boplats", "boplatssyd")

# A captcha frame may load inside the landlord's page. It can never be the page itself.
FRAME_HOSTS = (
    "google.com",
    "gstatic.com",
    "recaptcha.net",
    "hcaptcha.com",
    "challenges.cloudflare.com",
    "cookiebot.com",
    "cookiefirst.com",
    "cookieyes.com",
    "cookiebot.com",
)

# Ads and trackers: never loaded. It keeps the stream light and keeps the user out of ad networks.
BLOCKED_SUBRESOURCE_HOSTS = (
    "doubleclick.net",
    "googlesyndication.com",
    "btloader.com",
    "adnami.io",
    "lwadm.com",
    "get-advantage.org",
    "ad-delivery.net",
    "dns-finder.com",
    "seenthis.se",
    "privacy-mgmt.com",
    "googletagmanager.com",
    "google-analytics.com",
    "matomo.cloud",
    "facebook.net",
    "hotjar.com",
)

# Words that mean a BankID order is about to start. The request is stopped; the user is told why.
BANKID_MARKERS = ("bankid", "grandid", "signicat", "freja")


def live_site(source_id: str) -> LiveSite | None:
    if source_id in NEVER_LIVE:
        return None
    return LIVE_SITES.get(source_id)


def host_matches(host: str, domains: tuple[str, ...]) -> bool:
    host = (host or "").lower().strip(".")
    return any(host == d or host.endswith("." + d) for d in domains)


def host_of(url: str) -> str:
    try:
        return (urlsplit(url).hostname or "").lower()
    except ValueError:
        return ""


def public_url(url: str) -> str:
    """What the user sees in the address bar: scheme, host and path. No query, no fragment."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return ""
    return f"{parts.scheme}://{parts.hostname}{parts.path}"[:200]

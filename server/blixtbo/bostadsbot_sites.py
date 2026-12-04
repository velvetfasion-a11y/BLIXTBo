"""Per-site rules for Bostadsboten's connected accounts and auto-apply (GB-59bot).

Default: every site is OFF. Auto-apply for a site needs BOTH
  1. `officially_allowed=True` here, set only after the site gives a written OK, a partner deal or a public API, and
  2. the site id in env BOSTADSBOT_AUTO_APPLY_SITES (comma separated).
Qasa and BankID sites can never be switched on from env.
A grant is only a sealed session or OAuth token the user gave on the site's own page. Never a password.
"""

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class SitePolicy:
    id: str
    name: str
    # How a user may connect: "live_window" = logs in on the site's own page (GB-57), "oauth" = official OAuth, "none".
    connect: str
    officially_allowed: bool
    never: bool
    reason: str


POLICIES: dict[str, SitePolicy] = {
    p.id: p
    for p in (
        SitePolicy("bostadsformedlingen", "Bostadsförmedlingen", "none", False, True,
                   "Kräver BankID. Blixtbo kan inte legitimera dig och skickar inga automatiska intresseanmälningar där."),
        SitePolicy("qasa", "Qasa", "none", False, True,
                   "Blixtbo skickar aldrig automatiska meddelanden eller ansökningar på Qasa. Du skickar själv."),
        SitePolicy("homeq", "HomeQ", "live_window", False, False,
                   "Villkoren kräver ett skriftligt avtal för automatisk användning. Av tills ett avtal finns."),
        SitePolicy("sssb", "SSSB", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("wahlin", "Wåhlin Fastigheter", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("heimstaden", "Heimstaden", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("victoriahem", "Victoriahem", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("rikshem", "Rikshem", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("stena", "Stena Fastigheter", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("uppsala", "Bostadsförmedlingen i Uppsala", "live_window", False, False, "Inget officiellt API eller partneravtal ännu."),
        SitePolicy("boplats", "Boplats Göteborg", "none", False, True, "Kräver BankID. Du loggar in och söker själv."),
        SitePolicy("boplatssyd", "Boplats Syd", "none", False, True, "Kräver BankID. Du loggar in och söker själv."),
    )
}


def env_sites() -> set[str]:
    raw = os.environ.get("BOSTADSBOT_AUTO_APPLY_SITES", "")
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def auto_apply_enabled(site_id: str) -> bool:
    policy = POLICIES.get((site_id or "").lower())
    if policy is None or policy.never or not policy.officially_allowed:
        return False
    return policy.id in env_sites()


def oauth_available(site_id: str) -> bool:
    """No site offers an official OAuth for applicants today. A future provider sets connect='oauth' here."""
    policy = POLICIES.get((site_id or "").lower())
    return bool(policy and policy.connect == "oauth" and not policy.never)


def public_policies() -> list[dict]:
    return [
        {
            "id": p.id,
            "name": p.name,
            "connect": p.connect,
            "autoApply": auto_apply_enabled(p.id),
            "reason": p.reason,
        }
        for p in POLICIES.values()
    ]

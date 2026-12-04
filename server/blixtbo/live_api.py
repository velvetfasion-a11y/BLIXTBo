"""API side of the live login: hands a signed-in user a one-time ticket for the stream.

The stream itself runs in the "live" service (live_server.py). This file only decides who may open it.
"""

from __future__ import annotations

import time
from collections import defaultdict, deque

from fastapi import Depends, HTTPException

from blixtbo import live_ticket
from blixtbo.live_sites import LIVE_SITES, NEVER_LIVE, live_site
from blixtbo.models import User

START_LIMIT = 6
START_WINDOW = 600
_starts: dict[str, deque] = defaultdict(deque)


def _too_many(user_id: str) -> bool:
    now = time.monotonic()
    starts = _starts[user_id]
    while starts and now - starts[0] > START_WINDOW:
        starts.popleft()
    if len(starts) >= START_LIMIT:
        return True
    starts.append(now)
    return False


def register(app, require_user) -> None:
    @app.get("/live/sites")
    def live_sites(user: User = Depends(require_user)) -> dict:
        """Which landlords can be logged in to live, and which only with the app (BankID)."""
        return {"live": sorted(LIVE_SITES), "app_only": [s for s in NEVER_LIVE if s != "qasa"], "never": ["qasa"]}

    @app.post("/live/{source_id}/start")
    def live_start(source_id: str, body: dict, user: User = Depends(require_user)) -> dict:
        if source_id in NEVER_LIVE:
            if source_id == "qasa":
                raise HTTPException(status_code=400, detail="Blixtbo loggar inte in på Qasa åt dig.")
            raise HTTPException(status_code=400, detail="Den här hyresvärden använder BankID. Logga in i Blixtbo-appen på din egen enhet.")
        site = live_site(source_id)
        if site is None:
            raise HTTPException(status_code=404, detail="Den hyresvärden går inte att logga in på så här.")
        mode = str((body or {}).get("mode") or "login")
        if mode not in ("login", "signup"):
            raise HTTPException(status_code=400, detail="Okänt läge.")
        if _too_many(user.id):
            raise HTTPException(status_code=429, detail="Du har öppnat fönstret många gånger på kort tid. Vänta några minuter.")
        return {
            "ticket": live_ticket.issue(user.id, site.id, mode),
            "ws": "/api/live/ws",
            "site": {"id": site.id, "name": site.name, "domains": list(site.domains)},
            "expires_in": live_ticket.MAX_AGE,
            "idle_seconds": 600,
        }

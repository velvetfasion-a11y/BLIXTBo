"""Live login service: streams a server-side browser to the signed-in owner over an authenticated websocket.

Run: uvicorn blixtbo.live_server:app --host 0.0.0.0 --port 8091 (service "live"). nginx forwards /api/live/ws here.
This process has no WORKER_KEK and no private seal key: it can only seal a captured session for the worker.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
from collections import defaultdict, deque
from urllib.parse import urlsplit

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from blixtbo import crypto, live_ticket
from blixtbo.config import settings
from blixtbo.live_browser import Capture, LiveSession
from blixtbo.live_sites import live_site

MAX_SESSIONS = int(os.environ.get("LIVE_MAX_SESSIONS", "2"))
STARTS_PER_WINDOW = int(os.environ.get("LIVE_STARTS_PER_10_MIN", "8"))
WINDOW = 600

app = FastAPI(title="Blixtbo live login", docs_url=None, redoc_url=None, openapi_url=None)
sessions: dict[str, LiveSession] = {}
_starts: dict[str, deque] = defaultdict(deque)
# Tests may swap these.
site_override: dict = {}
allow_private = False


def _tag(user_id: str) -> str:
    return hashlib.sha256(user_id.encode()).hexdigest()[:6]


def allowed_origins() -> set[str]:
    found = {"https://blixtbo.se"}
    for value in (settings.public_app_url, settings.public_url, *(os.environ.get("LIVE_ALLOWED_ORIGINS", "").split(","))):
        parts = urlsplit((value or "").strip())
        if parts.scheme and parts.netloc:
            found.add(f"{parts.scheme}://{parts.netloc}")
    return found


def too_many(user_id: str) -> bool:
    now = time.monotonic()
    starts = _starts[user_id]
    while starts and now - starts[0] > WINDOW:
        starts.popleft()
    if len(starts) >= STARTS_PER_WINDOW:
        return True
    starts.append(now)
    return False


async def verify_capture(session: LiveSession, capture: Capture) -> str:
    """HomeQ answers for itself. Cookie landlords are checked by the worker afterwards."""
    if capture.kind != "token":
        return "ready"
    import httpx

    from blixtbo.adapters import homeq

    def ask() -> str:
        with httpx.Client(timeout=15.0) as client:
            response = homeq._verify(client, capture.value, None)
        if response.status_code != 200:
            return "no"
        email_ok, _kyc_ok = homeq._flags(homeq._json(response))
        return "ready" if email_ok else "wait"

    return await asyncio.to_thread(ask)


async def save_capture(session: LiveSession, capture: Capture) -> str:
    from blixtbo.db import session as db_session
    from blixtbo.models import Job

    payload = {"cookie": capture.value} if capture.kind == "cookie" else {"token": capture.value}
    sealed = crypto.seal_live_session(payload)
    db = db_session()
    try:
        job = Job(user_id=session.user_id, source_id=session.site.id, kind="store_live_session", payload=json.dumps({"sealed": sealed}))
        db.add(job)
        db.commit()
        return job.id
    finally:
        db.close()


@app.get("/health")
def health() -> dict:
    return {"ok": True, "open": len(sessions), "max": MAX_SESSIONS}


def _clamp(value, low: int, high: int, default: int) -> int:
    try:
        return max(low, min(high, int(value)))
    except (TypeError, ValueError):
        return default


@app.websocket("/ws")
async def stream(websocket: WebSocket) -> None:
    origin = websocket.headers.get("origin", "")
    if origin not in allowed_origins():
        await websocket.close(code=4403)
        return
    await websocket.accept()
    session: LiveSession | None = None
    try:
        hello = json.loads(await asyncio.wait_for(websocket.receive_text(), 10))
        ticket = live_ticket.redeem(str(hello.get("ticket") or "")) if isinstance(hello, dict) and hello.get("t") == "hello" else None
        if ticket is None:
            await websocket.send_json({"t": "error", "code": "auth", "text": "Sessionen gick ut. Öppna fönstret igen."})
            await websocket.close(code=4401)
            return
        user_id, source_id, mode = ticket["u"], ticket["s"], ticket["m"]
        site = site_override.get(source_id) or live_site(source_id)
        if site is None:
            await websocket.send_json({"t": "error", "code": "unsupported", "text": "Den här hyresvärden går inte att logga in på så här."})
            await websocket.close()
            return
        if too_many(user_id):
            await websocket.send_json({"t": "error", "code": "rate", "text": "Du har öppnat fönstret många gånger på kort tid. Vänta några minuter och försök igen."})
            await websocket.close()
            return
        older = sessions.get(user_id)
        if older is not None:
            await older.close("replaced")
            sessions.pop(user_id, None)
        if len(sessions) >= MAX_SESSIONS:
            await websocket.send_json({"t": "error", "code": "busy", "text": "Många kopplar just nu. Försök igen om en minut."})
            await websocket.close()
            return

        async def send(item) -> None:
            try:
                if isinstance(item, (bytes, bytearray)):
                    await websocket.send_bytes(bytes(item))
                else:
                    await websocket.send_json(item)
            except Exception:
                pass

        session = LiveSession(
            id=ticket["n"],
            user_id=user_id,
            site=site,
            mode=mode,
            width=_clamp(hello.get("w"), 320, 1100, 820),
            height=_clamp(hello.get("h"), 360, 1000, 760),
            send=send,
            on_capture=save_capture,
            verify=verify_capture if site.capture == "token" else None,
            allow_private=allow_private,
        )
        sessions[user_id] = session
        print(f"live open site={site.id} user={_tag(user_id)} w={session.width}", flush=True)
        try:
            await session.start()
        except Exception as exc:
            print(f"live start failed: {type(exc).__name__}", flush=True)
            await send({"t": "error", "code": "start", "text": "Webbläsaren kunde inte startas. Inget är kopplat. Försök igen om en stund."})
            await session.close("error")
            return
        while not session.closed:
            incoming = asyncio.ensure_future(websocket.receive_text())
            ended = asyncio.ensure_future(session.done.wait())
            await asyncio.wait({incoming, ended}, return_when=asyncio.FIRST_COMPLETED)
            if not incoming.done():
                incoming.cancel()
                break
            ended.cancel()
            raw = incoming.result()
            if len(raw) > 4000:
                continue
            try:
                message = json.loads(raw)
            except ValueError:
                continue
            await session.handle(message)
    except (WebSocketDisconnect, asyncio.TimeoutError, RuntimeError):
        pass
    finally:
        if session is not None:
            await session.close("left")
            if sessions.get(session.user_id) is session:
                sessions.pop(session.user_id, None)
            print(f"live close site={session.site.id} user={_tag(session.user_id)} reason={session.reason}", flush=True)
        try:
            await websocket.close()
        except Exception:
            pass


@app.on_event("startup")
async def cleanup_old_profiles() -> None:
    """A crash can leave a profile folder behind. None is older than the longest session."""
    import shutil

    from blixtbo.live_browser import LIVE_ROOT

    if LIVE_ROOT.exists():
        for folder in LIVE_ROOT.iterdir():
            shutil.rmtree(folder, ignore_errors=True)

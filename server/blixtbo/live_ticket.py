"""One-time ticket that lets a signed-in user open the live login stream.

The API (which knows who the user is) signs it. The live service only checks it. The ticket is
sent as the first websocket message, not in the URL, and works once for 60 seconds.
"""

from __future__ import annotations

import secrets
import time

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer

from blixtbo.config import settings

SALT = "blixtbo-live-login"
MAX_AGE = 60
_used: dict[str, float] = {}


def _serializer() -> URLSafeTimedSerializer:
    return URLSafeTimedSerializer(settings.app_secret, salt=SALT)


def issue(user_id: str, source_id: str, mode: str) -> str:
    return _serializer().dumps({"u": user_id, "s": source_id, "m": mode, "n": secrets.token_urlsafe(8)})


def redeem(token: str) -> dict | None:
    """Return {"u","s","m"} once. A second use, a forged or an old ticket returns None."""
    try:
        data = _serializer().loads(token, max_age=MAX_AGE)
    except (BadSignature, SignatureExpired):
        return None
    if not isinstance(data, dict) or data.get("m") not in ("login", "signup"):
        return None
    now = time.monotonic()
    for key in [k for k, t in _used.items() if now - t > MAX_AGE * 2]:
        _used.pop(key, None)
    nonce = str(data.get("n") or "")
    if not nonce or nonce in _used:
        return None
    _used[nonce] = now
    return data

"""Browser errors, reported by the web app. Kept in memory only (last 24 h, at most 500), no personal data.

The owner sees the count and a few samples in the admin. Each line is also printed, so `blixtbo-dc logs api` shows it.
"""

from __future__ import annotations

import re
import time
from collections import defaultdict, deque

_errors: deque = deque(maxlen=500)
_per_ip: dict[str, deque] = defaultdict(deque)
DAY = 86400
EMAIL_RE = re.compile(r"[^@\s]+@[^@\s]+")
TOKEN_RE = re.compile(r"(eyJ[\w-]{10,}\.[\w-]+\.[\w-]+|[A-Za-z0-9_-]{32,})")


def clean(text: object, limit: int) -> str:
    value = str(text or "")[:limit]
    value = EMAIL_RE.sub("<e-post>", value)
    return TOKEN_RE.sub("<token>", value).replace("\n", " ")


def allow(ip: str, now: float | None = None) -> bool:
    now = time.monotonic() if now is None else now
    seen = _per_ip[ip]
    while seen and now - seen[0] > 60:
        seen.popleft()
    if len(seen) >= 10:
        return False
    seen.append(now)
    return True


def record(body: dict, ip: str) -> bool:
    if not isinstance(body, dict) or not allow(ip):
        return False
    path = clean(body.get("path"), 120).split("?")[0]
    message = clean(body.get("message"), 300)
    source = clean(body.get("source"), 160).split("?")[0]
    if not message:
        return False
    _errors.append((time.time(), path, message, source))
    print(f"client_error path={path} msg={message[:200]} src={source}", flush=True)
    return True


def recent_client_errors(now: float | None = None) -> dict:
    now = time.time() if now is None else now
    recent = [item for item in _errors if now - item[0] <= DAY]
    samples = [{"at": int(at), "path": path, "message": message} for at, path, message, _src in recent[-10:]]
    return {"count": len(recent), "samples": samples}

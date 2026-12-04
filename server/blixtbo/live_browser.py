"""A real Chromium on our server that the user steers on the landlord's own page.

One browser process per user and landlord. The user sees the page as a stream of images (CDP screencast)
and taps and types into it. Blixtbo never reads what is typed: input is passed straight to the page.
Nothing is logged except that a session opened and closed. No screenshots are kept.

Safety rules in this file:
  * the main window can only open the landlord's own domains;
  * a request that would start BankID is stopped (our server must not hold a BankID session);
  * internal addresses are unreachable;
  * the window closes after 10 minutes without input, or 30 minutes in all;
  * when the landlord shows that the user is logged in, only the landlord's cookies (or HomeQ's token)
    are taken, sealed for the worker, and the whole browser profile is deleted.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import os
import re
import secrets
import shutil
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Awaitable, Callable

from blixtbo.account_browser import CAPTCHA_FRAMES, ROOT, USER_AGENT
from blixtbo.live_sites import (
    BANKID_MARKERS,
    BLOCKED_SUBRESOURCE_HOSTS,
    FRAME_HOSTS,
    LiveSite,
    host_matches,
    host_of,
    public_url,
)

IDLE_SECONDS = int(os.environ.get("LIVE_IDLE_SECONDS", "600"))
MAX_SECONDS = int(os.environ.get("LIVE_MAX_SECONDS", "1800"))
LIVE_ROOT = ROOT / "live"
MOBILE_UA = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
JWT_RE = re.compile(r"^eyJ[\w-]+\.[\w-]+\.[\w-]+$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
KEYS = {"Backspace", "Enter", "Tab", "Escape", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Shift+Tab", "Home", "End"}

LOGGED_IN_JS = """() => {
  const shown = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const password = [...document.querySelectorAll('input[type=password]')].some(shown);
  const logout = [...document.querySelectorAll('a,button,[role=menuitem]')].some((e) =>
    /^\\s*(logga ut|log out|sign out)\\s*$/i.test(e.innerText || e.textContent || ''));
  return { password, logout, path: location.pathname.toLowerCase() };
}"""

FOCUS_JS = """() => {
  const e = document.activeElement;
  if (!e) return null;
  const tag = (e.tagName || '').toLowerCase();
  const type = (e.getAttribute && e.getAttribute('type')) || '';
  const editable = tag === 'textarea' || e.isContentEditable || (tag === 'input' && !['checkbox','radio','button','submit','file','image','range','color'].includes(type.toLowerCase()));
  return { editable, type: type.toLowerCase(), mode: (e.getAttribute && e.getAttribute('inputmode')) || '' };
}"""

STORAGE_TOKEN_JS = """() => {
  const re = /^eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+$/;
  const scan = (v) => {
    if (typeof v === 'string') return re.test(v) ? v : null;
    if (v && typeof v === 'object') { for (const x of Object.values(v)) { const f = scan(x); if (f) return f; } }
    return null;
  };
  for (const store of [localStorage, sessionStorage]) {
    for (let i = 0; i < store.length; i++) {
      const raw = store.getItem(store.key(i));
      try { const f = scan(JSON.parse(raw)); if (f) return f; } catch (e) {}
      const f = scan(raw); if (f) return f;
    }
  }
  return null;
}"""

NO_POPUPS_JS = """(() => {
  window.open = (url) => { if (url) { location.href = url; } return null; };
  document.addEventListener('click', (ev) => {
    const a = ev.target && ev.target.closest ? ev.target.closest('a[target]') : null;
    if (a) a.setAttribute('target', '_self');
  }, true);
})();"""

PREFILL_JS = """(data) => {
  const shown = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const set = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  let filled = 0;
  const first = (data.name || '').trim().split(/\\s+/)[0] || '';
  const last = (data.name || '').trim().split(/\\s+/).slice(1).join(' ');
  const inputs = [...document.querySelectorAll('input,textarea')].filter((e) => shown(e) && !e.disabled && !e.readOnly);
  const has = (e) => [e.type, e.name, e.id, e.autocomplete, e.placeholder, e.getAttribute('aria-label')].join(' ').toLowerCase();
  const wantsFull = !inputs.some((e) => /(first|given|förnamn|fornamn)/.test(has(e)));
  for (const e of inputs) {
    if (e.type === 'password' || e.type === 'hidden' || e.type === 'checkbox' || e.type === 'radio' || e.value) continue;
    const text = has(e);
    if (/personnummer|pnr|ssn|social|bankid|kort|card|iban/.test(text)) continue;
    let value = '';
    if (e.type === 'email' || /e-?post|email/.test(text)) value = data.email;
    else if (/(first|given|förnamn|fornamn)/.test(text)) value = first;
    else if (/(last|family|surname|efternamn)/.test(text)) value = last;
    else if (e.type === 'tel' || /(telefon|mobil|phone|tel\\b)/.test(text)) value = data.phone;
    else if (wantsFull && /(^|\\s)(name|namn|fullname|full name)(\\s|$)/.test(text)) value = data.name;
    if (value) { set(e, value); filled += 1; }
  }
  return filled;
}"""


def _private_host(host: str) -> bool:
    if not host:
        return True
    if host in ("localhost",) or host.endswith((".local", ".internal", ".lan")) or "." not in host:
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    return ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast


def jwt_valid(token: str) -> bool:
    """Shape and expiry only. The landlord decides if it is accepted."""
    import base64

    if not JWT_RE.match(token or ""):
        return False
    try:
        body = token.split(".")[1]
        data = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    except Exception:
        return False
    exp = data.get("exp") if isinstance(data, dict) else None
    return exp is None or float(exp) > time.time() + 60


def cookie_header(cookies: list[dict], domains: tuple[str, ...]) -> str:
    """Only cookies that belong to the landlord's own domains, as one Cookie header."""
    pairs = []
    seen = set()
    for cookie in cookies:
        host = str(cookie.get("domain") or "").lstrip(".")
        if not host_matches(host, domains):
            continue
        name, value = str(cookie.get("name") or ""), str(cookie.get("value") or "")
        if not name or name in seen:
            continue
        if any(ord(ch) < 33 or ord(ch) > 126 or ch in ';,"\\' for ch in value):
            continue
        seen.add(name)
        pairs.append(f"{name}={value}")
    return "; ".join(pairs)


def clean_prefill(data: dict) -> dict:
    name = str(data.get("name") or "").strip()[:120]
    email = str(data.get("email") or "").strip()[:200]
    phone = re.sub(r"[^\d+\- ]", "", str(data.get("phone") or ""))[:30]
    return {"name": name, "email": email if EMAIL_RE.match(email) else "", "phone": phone}


@dataclass
class Capture:
    kind: str  # "cookie" | "token"
    value: str


@dataclass
class LiveSession:
    id: str
    user_id: str
    site: LiveSite
    mode: str
    width: int
    height: int
    send: Callable[[dict | bytes], Awaitable[None]]
    on_capture: Callable[["LiveSession", Capture], Awaitable[str]]
    allow_private: bool = False
    # "ready" | "wait" | "no": the landlord's own answer about a captured login (HomeQ: token check).
    verify: Callable[["LiveSession", Capture], Awaitable[str]] | None = None
    created: float = field(default_factory=time.monotonic)
    last_input: float = field(default_factory=time.monotonic)
    closed: bool = False
    reason: str = ""
    _pw: object = None
    _context: object = None
    _page: object = None
    _cdp: object = None
    _dir: Path | None = None
    _tasks: list = field(default_factory=list)
    _token: str = ""
    _frame_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    _pending: bytes | None = None
    _checked_at: float = 0.0
    _confirm: bool = False
    done: asyncio.Event = field(default_factory=asyncio.Event)

    # ---- lifecycle -------------------------------------------------------------------------

    async def start(self) -> None:
        from playwright.async_api import async_playwright

        LIVE_ROOT.mkdir(parents=True, exist_ok=True)
        digest = hashlib.sha256(f"{self.user_id}:{self.site.id}".encode()).hexdigest()[:12]
        self._dir = LIVE_ROOT / f"{digest}-{secrets.token_hex(6)}"
        self._dir.mkdir(parents=True, exist_ok=True)
        mobile = self.width < 700
        self._pw = await async_playwright().start()
        self._context = await self._pw.chromium.launch_persistent_context(
            str(self._dir),
            headless=True,
            user_agent=MOBILE_UA if mobile else USER_AGENT,
            locale="sv-SE",
            timezone_id="Europe/Stockholm",
            viewport={"width": self.width, "height": self.height},
            is_mobile=mobile,
            has_touch=mobile,
            accept_downloads=False,
            permissions=[],
            service_workers="block",
            args=[
                "--disable-dev-shm-usage",
                "--disable-gpu",
                "--disable-extensions",
                "--disable-background-networking",
                "--renderer-process-limit=2",
                "--js-flags=--max-old-space-size=256",
            ],
        )
        await self._context.add_init_script(NO_POPUPS_JS)
        await self._context.route("**/*", self._route)
        self._context.on("page", lambda page: asyncio.ensure_future(self._popup(page)))
        self._page = self._context.pages[0] if self._context.pages else await self._context.new_page()
        self._page.on("framenavigated", self._navigated)
        self._page.on("request", self._seen_request)
        self._cdp = await self._context.new_cdp_session(self._page)
        self._cdp.on("Page.screencastFrame", lambda event: asyncio.ensure_future(self._frame(event)))
        await self._cdp.send(
            "Page.startScreencast",
            {"format": "jpeg", "quality": 62, "maxWidth": self.width, "maxHeight": self.height, "everyNthFrame": 1},
        )
        await self.send({"t": "ready", "w": self.width, "h": self.height, "site": self.site.name})
        url = self.site.signup_url if self.mode == "signup" else self.site.login_url
        self._tasks = [asyncio.ensure_future(self._watch())]
        try:
            await self._page.goto(url, wait_until="domcontentloaded", timeout=30000)
        except Exception:
            await self.send({"t": "notice", "code": "slow", "text": f"{self.site.name} svarar långsamt. Vänta en stund eller tryck på ladda om."})

    async def close(self, reason: str = "closed") -> None:
        if self.closed:
            return
        self.closed = True
        self.reason = reason
        for task in self._tasks:
            if task is not asyncio.current_task():
                task.cancel()
        try:
            if self._cdp is not None:
                await self._cdp.send("Page.stopScreencast")
        except Exception:
            pass
        try:
            if self._context is not None:
                await asyncio.wait_for(self._context.close(), 10)
        except Exception:
            pass
        try:
            if self._pw is not None:
                await asyncio.wait_for(self._pw.stop(), 10)
        except Exception:
            pass
        if self._dir is not None:
            shutil.rmtree(self._dir, ignore_errors=True)
        self._token = ""
        try:
            await self.send({"t": "closed", "reason": reason})
        except Exception:
            pass
        self.done.set()

    # ---- network rules ---------------------------------------------------------------------

    def _allowed_host(self, host: str) -> bool:
        return host_matches(host, self.site.domains) or (self.allow_private and host in ("127.0.0.1", "localhost"))

    async def _route(self, route, request) -> None:
        url = request.url
        scheme = url.split(":", 1)[0].lower()
        if scheme in ("data", "blob", "about"):
            return await route.continue_()
        host = host_of(url)
        if scheme not in ("http", "https", "ws", "wss") or (_private_host(host) and not self._allowed_host(host)):
            return await route.abort()
        lowered = url.lower()
        if self._allowed_host(host) and any(marker in lowered for marker in BANKID_MARKERS):
            # The BankID tab itself is only a page. Starting an order (a POST or a background call) is not allowed here.
            if request.method != "GET" or request.resource_type in ("xhr", "fetch", "websocket", "eventsource"):
                await self.send({"t": "notice", "code": "bankid", "text": "BankID startas aldrig här. Logga in med lösenord, eller koppla i Blixtbo-appen på din egen enhet."})
                return await route.abort()
        if request.is_navigation_request():
            frame = request.frame
            main = frame.parent_frame is None
            if main and not self._allowed_host(host):
                await self.send({"t": "notice", "code": "blocked", "text": f"{host or 'Den sidan'} öppnas inte här. Du stannar hos {self.site.name}."})
                asyncio.ensure_future(self._recover())
                return await route.abort()
            if not main and not (self._allowed_host(host) or host_matches(host, FRAME_HOSTS)):
                return await route.abort()
        elif host_matches(host, BLOCKED_SUBRESOURCE_HOSTS):
            return await route.abort()
        await route.continue_()

    async def _recover(self) -> None:
        """A stopped navigation leaves a browser error page. Put the landlord's page back."""
        await asyncio.sleep(0.4)
        if self.closed:
            return
        try:
            if not self._allowed_host(host_of(self._page.url)):
                try:
                    await self._page.go_back(wait_until="domcontentloaded", timeout=8000)
                except Exception:
                    pass
                if not self._allowed_host(host_of(self._page.url)):
                    await self._page.goto(self.site.login_url, wait_until="domcontentloaded", timeout=20000)
        except Exception:
            pass

    async def _popup(self, page) -> None:
        try:
            await page.close()
        except Exception:
            pass

    def _seen_request(self, request) -> None:
        # HomeQ sends its token as "Authorization: JWT <token>" to its own API.
        if self.site.capture != "token" or self._token:
            return
        header = request.headers.get("authorization", "")
        if header.startswith("JWT ") and host_matches(host_of(request.url), self.site.domains):
            token = header[4:].strip()
            if jwt_valid(token):
                self._token = token

    def _navigated(self, frame) -> None:
        if frame.parent_frame is None and not self.closed:
            shown = public_url(frame.url)
            if shown:
                asyncio.ensure_future(self.send({"t": "url", "url": shown, "host": host_of(shown)}))

    # ---- stream ----------------------------------------------------------------------------

    async def _frame(self, event: dict) -> None:
        if self.closed:
            return
        try:
            self._pending = __import__("base64").b64decode(event["data"])
            if not self._frame_lock.locked():
                async with self._frame_lock:
                    while self._pending is not None and not self.closed:
                        data, self._pending = self._pending, None
                        await self.send(data)
        finally:
            try:
                await self._cdp.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})
            except Exception:
                pass

    # ---- input from the user -----------------------------------------------------------------

    def touch(self) -> None:
        self.last_input = time.monotonic()

    def _xy(self, message: dict) -> tuple[float, float]:
        x = min(max(float(message.get("x", 0)), 0.0), 1.0) * self.width
        y = min(max(float(message.get("y", 0)), 0.0), 1.0) * self.height
        return x, y

    async def handle(self, message: dict) -> None:
        if self.closed or not isinstance(message, dict):
            return
        kind = message.get("t")
        page = self._page
        try:
            if kind == "tap":
                self.touch()
                x, y = self._xy(message)
                await page.mouse.click(x, y)
            elif kind == "scroll":
                self.touch()
                x, y = self._xy(message)
                await page.mouse.move(x, y)
                await page.mouse.wheel(0, max(-2000.0, min(2000.0, float(message.get("dy", 0)))))
            elif kind == "text":
                self.touch()
                text = str(message.get("text") or "")[:500]
                if text:
                    await page.keyboard.insert_text(text)
            elif kind == "key":
                self.touch()
                key = str(message.get("key") or "")
                if key in KEYS:
                    await page.keyboard.press(key)
            elif kind == "prefill":
                self.touch()
                data = clean_prefill(message)
                filled = await page.evaluate(PREFILL_JS, data)
                await self.send({"t": "prefilled", "count": int(filled or 0)})
            elif kind == "reload":
                self.touch()
                await page.reload(wait_until="domcontentloaded", timeout=30000)
            elif kind == "back":
                self.touch()
                await page.go_back(wait_until="domcontentloaded", timeout=30000)
            elif kind == "confirm":
                # "Jag är inloggad": the user says so; the same checks still apply (no login form, no guest page).
                self.touch()
                self._confirm = True
                self._checked_at = 0.0
                await self.send({"t": "notice", "code": "checking", "text": "Kontrollerar att du är inloggad…"})
            elif kind == "ping":
                pass
        except Exception:
            # A page that is busy or gone must not end the session. The next input tries again.
            pass

    # ---- watching --------------------------------------------------------------------------

    async def _watch(self) -> None:
        last_focus = None
        while not self.closed:
            await asyncio.sleep(1.2)
            now = time.monotonic()
            if now - self.last_input > IDLE_SECONDS:
                await self.close("idle")
                return
            if now - self.created > MAX_SECONDS:
                await self.close("max")
                return
            page = self._page
            try:
                focus = await page.evaluate(FOCUS_JS)
                if focus != last_focus:
                    last_focus = focus
                    await self.send({"t": "focus", "editable": bool(focus and focus.get("editable")), "type": (focus or {}).get("type", "")})
                capture = await self._detect()
            except Exception:
                continue
            if self._confirm and capture is None:
                self._confirm = False
                await self.send({"t": "notice", "code": "not_in", "text": f"Vi ser inte att du är inloggad hos {self.site.name} än. Logga in i fönstret först."})
            if capture is not None and now - self._checked_at >= 4:
                self._checked_at = now
                answer = await self._ready(capture)
                self._confirm = False
                if answer == "ready":
                    await self._finish(capture)
                    return
                if answer == "wait":
                    await self.send({"t": "notice", "code": "step", "text": f"Gör klart de sista stegen hos {self.site.name} i fönstret. Då kopplas kontot."})

    async def _ready(self, capture: Capture) -> str:
        if self.verify is None:
            return "ready"
        try:
            return await self.verify(self, capture)
        except Exception:
            return "no"

    async def _detect(self) -> Capture | None:
        page = self._page
        if not self._allowed_host(host_of(page.url)):
            return None
        if self.site.capture == "token":
            token = self._token
            if not token:
                try:
                    token = await page.evaluate(STORAGE_TOKEN_JS) or ""
                except Exception:
                    token = ""
                if not token:
                    for cookie in await self._context.cookies():
                        if host_matches(str(cookie.get("domain") or "").lstrip("."), self.site.domains) and JWT_RE.match(str(cookie.get("value") or "")):
                            token = cookie["value"]
                            break
            if token and jwt_valid(token):
                self._token = token
                return Capture("token", token)
            return None
        state = await page.evaluate(LOGGED_IN_JS)
        looks_in = state["logout"] or self._confirm
        if looks_in and not state["password"] and not any(part in state["path"] for part in self.site.guest_paths):
            header = cookie_header(await self._context.cookies(), self.site.domains)
            if header:
                return Capture("cookie", header)
        return None

    async def _finish(self, capture: Capture) -> None:
        await self.send({"t": "saving"})
        try:
            job_id = await self.on_capture(self, capture)
        except Exception:
            await self.send({"t": "error", "code": "save", "text": "Vi kunde inte spara inloggningen. Inget är kopplat. Försök igen."})
            await self.close("error")
            return
        await self.send({"t": "captured", "job_id": job_id})
        await self.close("captured")

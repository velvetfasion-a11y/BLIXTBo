"""GB-58: account mail from support@blixtbo.se (Zoho SMTP) instead of Firebase's default sender.

- POST /auth/password-reset   {email}   -> always {"ok": true}; no hint whether an account exists
- POST /auth/verify-email     (Bearer ID token of the new e-post/lösenord user) -> {"ok": true}
- GET/PUT /account/mail-prefs  e-mail reminders on/off (bostadsbot and keep-alive mail)

Links are made with firebase-admin and rewritten to https://blixtbo.se/auth/action (the page that
applies the oobCode), so nothing points at firebaseapp.com. Links and addresses are never logged.
"""

import logging
import re
import threading
import time
from urllib.parse import parse_qs, urlencode, urlparse

from fastapi import BackgroundTasks, Depends, HTTPException, Request
from sqlalchemy.orm import Session

from blixtbo import mailer
from blixtbo.config import settings
from blixtbo.models import User

log = logging.getLogger("blixtbo.authmail")

ACTION_URL = "https://blixtbo.se/auth/action"
CONTINUE_RESET = "https://blixtbo.se/"
CONTINUE_VERIFY = "https://blixtbo.se/?bekraftad=1"
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,}$")

# In-memory sliding windows. The API runs as one process; a restart clears them, which is acceptable.
WINDOW = 3600
LIMIT_RESET_IP = 10
LIMIT_RESET_EMAIL = 3
LIMIT_VERIFY_IP = 20
LIMIT_VERIFY_UID = 5

_hits: dict[str, list[float]] = {}
_lock = threading.Lock()


def reset_limits() -> None:
    with _lock:
        _hits.clear()


def _allow(key: str, limit: int, now: float | None = None) -> bool:
    """Record an attempt. False when the window already holds `limit` attempts."""
    now = time.monotonic() if now is None else now
    with _lock:
        if len(_hits) > 5000:
            for old in [k for k, v in _hits.items() if not v or now - v[-1] > WINDOW]:
                _hits.pop(old, None)
        recent = [t for t in _hits.get(key, []) if now - t < WINDOW]
        if len(recent) >= limit:
            _hits[key] = recent
            return False
        recent.append(now)
        _hits[key] = recent
        return True


def client_ip(request: Request) -> str:
    return request.headers.get("x-real-ip") or (request.client.host if request.client else "") or "unknown"


def action_link(firebase_link: str) -> str:
    """Rewrite a Firebase action link to our own page: mode, oobCode, continueUrl, lang=sv."""
    query = parse_qs(urlparse(firebase_link).query)
    params = {"mode": (query.get("mode") or [""])[0], "oobCode": (query.get("oobCode") or [""])[0]}
    if not params["mode"] or not params["oobCode"]:
        raise ValueError("unexpected action link")
    cont = (query.get("continueUrl") or [""])[0]
    if cont:
        params["continueUrl"] = cont
    params["lang"] = "sv"
    return f"{ACTION_URL}?{urlencode(params)}"


def _settings(url: str):
    from firebase_admin import auth

    return auth.ActionCodeSettings(url=url, handle_code_in_app=False)


def make_reset_link(email: str) -> str | None:
    """None when there is no account for the address."""
    from firebase_admin import auth

    from blixtbo.firebase_app import init_firebase

    init_firebase()
    # GB-62: Firebase answers an unknown address with UnexpectedResponseError (EMAIL_NOT_FOUND), not
    # UserNotFoundError. Look the account up first so "no account" is an info line, not a warning.
    try:
        auth.get_user_by_email(email)
    except auth.UserNotFoundError:
        return None
    try:
        link = auth.generate_password_reset_link(email, _settings(CONTINUE_RESET))
    except auth.UserNotFoundError:
        return None
    except Exception as caught:
        if "EMAIL_NOT_FOUND" in str(caught) or "USER_NOT_FOUND" in str(caught):
            return None
        raise
    return action_link(link)


def make_verify_link(email: str) -> str:
    from firebase_admin import auth

    from blixtbo.firebase_app import init_firebase

    init_firebase()
    return action_link(auth.generate_email_verification_link(email, _settings(CONTINUE_VERIFY)))


FOOTER_RESET = "Om du inte bad om det här kan du strunta i mejlet. Ditt lösenord ändras inte."
FOOTER_VERIFY = "Om du inte skapade ett konto hos Blixtbo kan du strunta i mejlet."


def reset_message(link: str) -> tuple[str, str, str]:
    subject = "Välj ett nytt lösenord hos Blixtbo"
    text = (
        "Hej!\n\nVi fick en begäran om att välja ett nytt lösenord för ditt Blixtbo-konto. "
        "Öppna länken nedan för att välja ett nytt.\n\n"
        f"{link}\n\n"
        "Länken kan bara användas en gång och gäller en kort stund. "
        f"{FOOTER_RESET}\n\n/Blixtbo\n"
    )
    html = mailer.render_html(
        subject,
        "Hej!\n\nVi fick en begäran om att välja ett nytt lösenord för ditt Blixtbo-konto. Tryck på knappen för att välja ett nytt.",
        button=("Välj nytt lösenord", link),
        footer=f"Länken kan bara användas en gång och gäller en kort stund. {FOOTER_RESET}\nFungerar inte knappen? Kopiera den här adressen till webbläsaren:\n{link}",
    )
    return subject, text, html


def verify_message(link: str) -> tuple[str, str, str]:
    subject = "Bekräfta din e-postadress hos Blixtbo"
    text = (
        "Hej!\n\nVälkommen till Blixtbo. Öppna länken nedan för att bekräfta din e-postadress.\n\n"
        f"{link}\n\n{FOOTER_VERIFY}\n\n/Blixtbo\n"
    )
    html = mailer.render_html(
        subject,
        "Hej!\n\nVälkommen till Blixtbo. Tryck på knappen för att bekräfta din e-postadress.",
        button=("Bekräfta e-postadressen", link),
        footer=f"{FOOTER_VERIFY}\nFungerar inte knappen? Kopiera den här adressen till webbläsaren:\n{link}",
    )
    return subject, text, html


def send_reset(email: str) -> None:
    """Runs in the background. Any problem is logged without address or link."""
    try:
        link = make_reset_link(email)
        if link is None:
            log.info("reset_no_account")
            return
        subject, text, html = reset_message(link)
        mailer.send(email, subject, text, html=html)
    except Exception as caught:  # firebase-admin or SMTP trouble must not reach the caller
        log.warning("reset_failed %s", type(caught).__name__)


def register(app, get_db, require_user) -> None:
    @app.post("/auth/password-reset")
    def password_reset(body: dict, request: Request, background: BackgroundTasks) -> dict:
        email = str((body or {}).get("email") or "").strip().lower()
        if not EMAIL_RE.match(email) or len(email) > 320:
            raise HTTPException(status_code=400, detail="Skriv en giltig e-postadress.")
        if not _allow(f"reset:ip:{client_ip(request)}", LIMIT_RESET_IP):
            raise HTTPException(status_code=429, detail="Du har bett om många länkar på kort tid. Försök igen om en stund.")
        # Per address: stay silent, so the answer is the same whether or not the address has an account.
        if _allow(f"reset:email:{email}", LIMIT_RESET_EMAIL):
            background.add_task(send_reset, email)
        return {"ok": True}

    @app.post("/auth/verify-email")
    def verify_email(request: Request) -> dict:
        header = request.headers.get("authorization") or ""
        token = header.split(" ", 1)[1].strip() if header.lower().startswith("bearer ") else ""
        if not token:
            raise HTTPException(status_code=401)
        try:
            from blixtbo.firebase_app import verify_id_token

            decoded = verify_id_token(token)
        except Exception:
            raise HTTPException(status_code=401)
        email = str(decoded.get("email") or "").strip().lower()
        uid = str(decoded.get("uid") or "")
        provider = str((decoded.get("firebase") or {}).get("sign_in_provider") or "")
        if not email or not uid or provider != "password":
            raise HTTPException(status_code=400, detail="Det här kontot behöver ingen bekräftelse.")
        if decoded.get("email_verified") is True:
            return {"ok": True, "sent": False}
        if not _allow(f"verify:ip:{client_ip(request)}", LIMIT_VERIFY_IP) or not _allow(f"verify:uid:{uid}", LIMIT_VERIFY_UID):
            raise HTTPException(status_code=429, detail="Du har bett om många mejl på kort tid. Försök igen om en stund.")
        try:
            subject, text, html = verify_message(make_verify_link(email))
        except Exception as caught:
            log.warning("verify_link_failed %s", type(caught).__name__)
            raise HTTPException(status_code=502, detail="Vi kunde inte skicka mejlet just nu.")
        if not mailer.send(email, subject, text, html=html):
            raise HTTPException(status_code=502, detail="Vi kunde inte skicka mejlet just nu.")
        return {"ok": True, "sent": True}

    @app.get("/account/mail-prefs")
    def get_mail_prefs(user: User = Depends(require_user)) -> dict:
        return {"reminders": user.mail_reminders is not False}

    @app.put("/account/mail-prefs")
    def put_mail_prefs(body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        if not isinstance(body, dict) or not isinstance(body.get("reminders"), bool):
            raise HTTPException(status_code=400, detail="Ogiltigt värde.")
        row = db.get(User, user.id)
        if row is None:
            raise HTTPException(status_code=404)
        row.mail_reminders = body["reminders"]
        db.commit()
        return {"reminders": row.mail_reminders}

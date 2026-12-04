"""Bostadsboten (GB-59bot): a helper that works on the user's own Blixtbo data.

- Queue tracker the user fills in (points, queue days, renew/login/fee dates).
- Reminders before a queue date: an in-app notice, plus e-mail when SMTP is configured.
- Application drafts the user sends themselves. Nothing here sends anything to a landlord.
- Connected-account hooks: only sealed session/OAuth grants, never a password. Auto-apply is off for every site.
- Chat: fixed intents with buttons first; the support model is only a fallback when it is configured.
"""

import re
import time
from datetime import date, datetime, timedelta, timezone

from fastapi import Depends, HTTPException
from sqlalchemy.orm import Session

from blixtbo import mailer
from blixtbo.bostadsbot_models import BotConnectedAccount, BotDraft, BotQueue
from blixtbo.bostadsbot_sites import POLICIES, auto_apply_enabled, oauth_available, public_policies
from blixtbo.models import LandlordLogin, Notice, User, utcnow

MAX_QUEUES = 40
MAX_DRAFTS = 60
REMIND_BUCKETS = (0, 1, 7, 14)
MONTHS = ("januari", "februari", "mars", "april", "maj", "juni", "juli", "augusti", "september", "oktober", "november", "december")
FORBIDDEN_KEYS = re.compile(r"(pass|lösen|losen|pwd|pin|personnummer|bankid|otp|secret)", re.IGNORECASE)
APP_URL = "https://blixtbo.se"

DEADLINE_LABEL = {
    "renew": "Förnya kön",
    "login": "Logga in",
    "fee": "Betala köavgiften",
}


class BotError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status = status
        self.detail = detail


# ---------- time ----------

def today_se(now: datetime | None = None) -> date:
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    try:
        from zoneinfo import ZoneInfo

        return now.astimezone(ZoneInfo("Europe/Stockholm")).date()
    except Exception:
        return (now + timedelta(hours=1)).date()


def sv_date(value: date) -> str:
    return f"{value.day} {MONTHS[value.month - 1]}"


# ---------- validation ----------

def refuse_secrets(body: object) -> None:
    """The bot never takes a third-party password, PIN or BankID material, not even by accident."""
    if isinstance(body, dict):
        for key, value in body.items():
            if FORBIDDEN_KEYS.search(str(key)):
                raise BotError(400, "Blixtbo tar aldrig emot lösenord, koder eller BankID. Logga in själv på sidan.")
            refuse_secrets(value)
    elif isinstance(body, list):
        for item in body:
            refuse_secrets(item)


def _text(value: object, limit: int) -> str:
    return re.sub(r"\s+", " ", str(value or "")).strip()[:limit]


def _url(value: object) -> str:
    raw = str(value or "").strip()
    if not raw:
        return ""
    if not raw.startswith("https://") or len(raw) > 500 or any(ch in raw for ch in " <>\"'"):
        raise BotError(400, "Länken måste börja med https://.")
    return raw


def _int(value: object, field: str) -> int | None:
    if value in (None, ""):
        return None
    try:
        number = int(value)
    except (TypeError, ValueError) as exc:
        raise BotError(400, f"{field} måste vara ett heltal.") from exc
    if number < 0 or number > 1_000_000:
        raise BotError(400, f"{field} ser inte rätt ut.")
    return number


def _date(value: object, field: str) -> date | None:
    if value in (None, ""):
        return None
    try:
        parsed = date.fromisoformat(str(value)[:10])
    except ValueError as exc:
        raise BotError(400, f"{field}: skriv datumet som ÅÅÅÅ-MM-DD.") from exc
    if parsed.year < 1990 or parsed.year > 2100:
        raise BotError(400, f"{field} ser inte rätt ut.")
    return parsed


# ---------- queues ----------

def next_deadline(queue: BotQueue) -> tuple[str, date] | None:
    found = [(kind, value) for kind, value in (("renew", queue.renew_by), ("login", queue.login_by), ("fee", queue.fee_due)) if value]
    if not found:
        return None
    return min(found, key=lambda item: item[1])


def queue_json(queue: BotQueue, today: date, connected: set[str]) -> dict:
    deadline = next_deadline(queue)
    days_left = (deadline[1] - today).days if deadline else None
    state = "ok"
    if deadline is None:
        state = "no_date"
    elif days_left is not None and days_left < 0:
        state = "overdue"
    elif days_left is not None and days_left <= 7:
        state = "urgent"
    elif days_left is not None and days_left <= 21:
        state = "soon"
    queue_days = queue.queue_days
    if queue_days is None and queue.since:
        queue_days = max(0, (today - queue.since).days)
    return {
        "id": queue.id,
        "sourceId": queue.source_id,
        "name": queue.name,
        "url": queue.url,
        "points": queue.points,
        "queueDays": queue_days,
        "queueDaysEntered": queue.queue_days is not None,
        "since": queue.since.isoformat() if queue.since else None,
        "renewBy": queue.renew_by.isoformat() if queue.renew_by else None,
        "loginBy": queue.login_by.isoformat() if queue.login_by else None,
        "feeDue": queue.fee_due.isoformat() if queue.fee_due else None,
        "note": queue.note,
        "reminders": bool(queue.reminders),
        "origin": queue.origin,
        "connected": queue.source_id in connected,
        "next": {
            "kind": deadline[0],
            "label": DEADLINE_LABEL[deadline[0]],
            "date": deadline[1].isoformat(),
            "daysLeft": days_left,
        }
        if deadline
        else None,
        "state": state,
    }


def _apply_queue_fields(queue: BotQueue, body: dict, *, partial: bool) -> None:
    def has(key: str) -> bool:
        return key in body or not partial

    if has("name"):
        name = _text(body.get("name"), 160)
        if len(name) < 2:
            raise BotError(400, "Skriv vilken kö det är.")
        queue.name = name
    if has("sourceId"):
        queue.source_id = re.sub(r"[^a-z0-9_-]", "", str(body.get("sourceId") or "annan").lower())[:64] or "annan"
    if has("url"):
        queue.url = _url(body.get("url"))
    if has("points"):
        queue.points = _int(body.get("points"), "Poäng")
    if has("queueDays"):
        queue.queue_days = _int(body.get("queueDays"), "Ködagar")
    if has("since"):
        queue.since = _date(body.get("since"), "Står i kön sedan")
    if has("renewBy"):
        queue.renew_by = _date(body.get("renewBy"), "Förnya senast")
    if has("loginBy"):
        queue.login_by = _date(body.get("loginBy"), "Logga in senast")
    if has("feeDue"):
        queue.fee_due = _date(body.get("feeDue"), "Betala avgiften senast")
    if has("note"):
        queue.note = _text(body.get("note"), 500)
    if "reminders" in body:
        queue.reminders = bool(body.get("reminders"))
    elif not partial:
        queue.reminders = True
    queue.last_reminder_key = ""  # dates may have moved: remind again from the right step
    queue.updated_at = utcnow()


def _connected_sources(db: Session, user: User) -> set[str]:
    rows = db.query(LandlordLogin.source_id).filter(LandlordLogin.user_id == user.id, LandlordLogin.status == "active").all()
    return {row[0] for row in rows}


def list_queues(db: Session, user: User, now: datetime | None = None) -> list[dict]:
    today = today_se(now)
    connected = _connected_sources(db, user)
    rows = db.query(BotQueue).filter_by(user_id=user.id).order_by(BotQueue.created_at.asc()).all()
    views = [queue_json(row, today, connected) for row in rows]
    views.sort(key=lambda v: (v["next"] is None, v["next"]["daysLeft"] if v["next"] else 0, v["name"].lower()))
    return views


def create_queue(db: Session, user: User, body: dict) -> dict:
    refuse_secrets(body)
    if db.query(BotQueue).filter_by(user_id=user.id).count() >= MAX_QUEUES:
        raise BotError(409, f"Högst {MAX_QUEUES} köer.")
    queue = BotQueue(user_id=user.id, origin="manual")
    _apply_queue_fields(queue, body, partial=False)
    db.add(queue)
    db.commit()
    return queue_json(queue, today_se(), _connected_sources(db, user))


def _own_queue(db: Session, user: User, queue_id: str) -> BotQueue:
    queue = db.get(BotQueue, queue_id)
    if queue is None or queue.user_id != user.id:
        raise BotError(404, "Kön finns inte.")
    return queue


def update_queue(db: Session, user: User, queue_id: str, body: dict) -> dict:
    refuse_secrets(body)
    queue = _own_queue(db, user, queue_id)
    _apply_queue_fields(queue, body, partial=True)
    db.commit()
    return queue_json(queue, today_se(), _connected_sources(db, user))


def delete_queue(db: Session, user: User, queue_id: str) -> dict:
    queue = _own_queue(db, user, queue_id)
    db.delete(queue)
    db.commit()
    return {"ok": True}


# ---------- reminders ----------

def _bucket(days_left: int) -> int | None:
    if days_left > REMIND_BUCKETS[-1]:
        return None
    for bucket in REMIND_BUCKETS:
        if days_left <= bucket:
            return bucket
    return None


def reminder_text(queue: BotQueue, kind: str, when: date, days_left: int) -> tuple[str, str]:
    action = DEADLINE_LABEL[kind]
    kept = f"{queue.queue_days} ködagar" if queue.queue_days else f"{queue.points} poäng" if queue.points else "din plats i kön"
    if days_left < 0:
        title = f"{queue.name}: {action.lower()} – datumet har passerat"
        body = f"{action} hos {queue.name} skulle göras senast {sv_date(when)}. Logga in och kolla att {kept} finns kvar."
    elif days_left == 0:
        title = f"{queue.name}: {action.lower()} idag"
        body = f"{action} hos {queue.name} idag så att du behåller {kept}."
    else:
        title = f"{queue.name}: {action.lower()} senast {sv_date(when)}"
        body = f"{action} hos {queue.name} senast {sv_date(when)} (om {days_left} {'dag' if days_left == 1 else 'dagar'}) så att du behåller {kept}."
    return title[:160], body


def queue_due_bot_reminders(db: Session, now: datetime | None = None) -> int:
    """Worker tick. One notice (and one e-mail when SMTP is on) per queue date and step: 14, 7, 1 and 0 days."""
    today = today_se(now)
    horizon = today + timedelta(days=REMIND_BUCKETS[-1])
    rows = (
        db.query(BotQueue)
        .filter(BotQueue.reminders.is_(True))
        .filter((BotQueue.renew_by <= horizon) | (BotQueue.login_by <= horizon) | (BotQueue.fee_due <= horizon))
        .limit(500)
        .all()
    )
    sent = 0
    for queue in rows:
        deadline = next_deadline(queue)
        if deadline is None:
            continue
        kind, when = deadline
        days_left = (when - today).days
        if days_left < -3:
            continue  # long past: one overdue notice was enough
        bucket = _bucket(days_left)
        if bucket is None:
            continue
        key = f"{kind}:{when.isoformat()}:{bucket}"
        if queue.last_reminder_key == key:
            continue
        user = db.get(User, queue.user_id)
        if user is None or user.deleted_at is not None or user.auth_method == "deleted":
            continue
        title, body = reminder_text(queue, kind, when, days_left)
        db.add(
            Notice(
                user_id=user.id,
                kind=f"bot:{queue.id[:12]}:{kind}"[:80],
                title=title,
                body=body,
                action_label=f"Öppna {queue.name}"[:80] if queue.url else "Bostadsboten",
                action_href=queue.url or "/bot",
                secondary_label="Bostadsboten" if queue.url else "",
                secondary_href="/bot" if queue.url else "",
            )
        )
        mail = (
            f"Hej!\n\n{body}\n\n"
            + (f"Logga in själv här: {queue.url}\n\n" if queue.url else "")
            + "Blixtbo ser aldrig ditt lösenord och kan inte legitimera dig med BankID.\n"
            + f"Ändra datum eller stäng av påminnelsen i Bostadsboten: {APP_URL}/bot\n"
            + f"Vill du inte ha påminnelser på e-post alls? Stäng av dem under Inställningar: {APP_URL}/installningar\n\n/Blixtbo\n"
        )
        if user.mail_reminders is not False:
            mailer.send(user.email, title, mail)
        queue.last_reminder_key = key
        sent += 1
    db.commit()
    return sent


# ---------- drafts ----------

def draft_json(row: BotDraft) -> dict:
    return {
        "id": row.id,
        "listingId": row.listing_id,
        "sourceId": row.source_id,
        "address": row.address,
        "url": row.url,
        "message": row.message,
        "status": row.status,
        "createdAt": row.created_at.isoformat() if row.created_at else None,
        "updatedAt": row.updated_at.isoformat() if row.updated_at else None,
    }


def list_drafts(db: Session, user: User) -> list[dict]:
    rows = db.query(BotDraft).filter_by(user_id=user.id).order_by(BotDraft.updated_at.desc()).limit(MAX_DRAFTS).all()
    return [draft_json(row) for row in rows]


def save_draft(db: Session, user: User, body: dict) -> dict:
    refuse_secrets(body)
    listing_id = _text(body.get("listingId"), 80)
    if not listing_id:
        raise BotError(400, "Vilken bostad gäller utkastet?")
    message = str(body.get("message") or "").strip()[:4000]
    if len(message) < 10:
        raise BotError(400, "Utkastet är för kort.")
    existing = db.query(BotDraft).filter_by(user_id=user.id, listing_id=listing_id).first()
    if existing is None:
        if db.query(BotDraft).filter_by(user_id=user.id).count() >= MAX_DRAFTS:
            raise BotError(409, f"Högst {MAX_DRAFTS} utkast. Ta bort några gamla först.")
        existing = BotDraft(user_id=user.id, listing_id=listing_id)
        db.add(existing)
    existing.source_id = re.sub(r"[^a-z0-9_-]", "", str(body.get("sourceId") or "").lower())[:64]
    existing.address = _text(body.get("address"), 300)
    existing.url = _url(body.get("url"))
    existing.message = message
    if existing.status not in ("draft", "sent_by_user", "dismissed"):
        existing.status = "draft"
    existing.updated_at = utcnow()
    db.commit()
    return draft_json(existing)


def update_draft(db: Session, user: User, draft_id: str, body: dict) -> dict:
    refuse_secrets(body)
    row = db.get(BotDraft, draft_id)
    if row is None or row.user_id != user.id:
        raise BotError(404, "Utkastet finns inte.")
    if "message" in body:
        message = str(body.get("message") or "").strip()[:4000]
        if len(message) < 10:
            raise BotError(400, "Utkastet är för kort.")
        row.message = message
    if "status" in body:
        status = str(body.get("status"))
        if status not in ("draft", "sent_by_user", "dismissed"):
            raise BotError(400, "Okänd status.")
        row.status = status
    row.updated_at = utcnow()
    db.commit()
    return draft_json(row)


def delete_draft(db: Session, user: User, draft_id: str) -> dict:
    row = db.get(BotDraft, draft_id)
    if row is None or row.user_id != user.id:
        raise BotError(404, "Utkastet finns inte.")
    db.delete(row)
    db.commit()
    return {"ok": True}


# ---------- connected accounts (hooks) ----------

def connected_accounts(db: Session, user: User) -> list[dict]:
    grants = {
        row.site_id: row
        for row in db.query(BotConnectedAccount).filter_by(user_id=user.id).filter(BotConnectedAccount.revoked_at.is_(None)).all()
    }
    logins = {row.source_id: row.status for row in db.query(LandlordLogin).filter_by(user_id=user.id).all()}
    views = []
    for policy in public_policies():
        grant = grants.get(policy["id"])
        views.append(
            {
                **policy,
                "granted": grant is not None,
                "grantKind": grant.kind if grant else None,
                "grantedAt": grant.granted_at.isoformat() if grant and grant.granted_at else None,
                "loginStatus": logins.get(policy["id"]),
            }
        )
    return views


def store_grant(db: Session, user: User, site_id: str, *, kind: str, token: str, scopes: str = "", expires_at: datetime | None = None) -> BotConnectedAccount:
    """Called by a future official OAuth callback. Seals the token for the worker; the API cannot open it."""
    from blixtbo.crypto import seal_live_session

    if kind not in ("oauth", "session"):
        raise BotError(400, "Okänd koppling.")
    if site_id not in POLICIES or POLICIES[site_id].never:
        raise BotError(409, "Den här sidan går inte att koppla.")
    sealed = seal_live_session({"token": token})
    row = db.query(BotConnectedAccount).filter_by(user_id=user.id, site_id=site_id).first()
    if row is None:
        row = BotConnectedAccount(user_id=user.id, site_id=site_id, kind=kind)
        db.add(row)
    row.kind = kind
    row.sealed_token = sealed
    row.scopes = _text(scopes, 300)
    row.granted_at = utcnow()
    row.expires_at = expires_at
    row.revoked_at = None
    row.auto_apply = False  # never on by default; see bostadsbot_sites.auto_apply_enabled
    db.commit()
    return row


def grant_request(db: Session, user: User, site_id: str, body: dict) -> dict:
    refuse_secrets(body)
    site_id = (site_id or "").lower()
    policy = POLICIES.get(site_id)
    if policy is None:
        raise BotError(404, "Okänd sida.")
    if policy.never:
        raise BotError(409, policy.reason)
    if not oauth_available(site_id):
        raise BotError(409, "Den här sidan har ingen officiell koppling ännu. Logga in själv i det säkra fönstret under Kopplingar.")
    raise BotError(409, "Kopplingen startas från sidans egen inloggning.")


def revoke_grant(db: Session, user: User, site_id: str) -> dict:
    row = db.query(BotConnectedAccount).filter_by(user_id=user.id, site_id=(site_id or "").lower()).first()
    if row is not None:
        row.sealed_token = None
        row.revoked_at = utcnow()
        row.auto_apply = False
        db.commit()
    return {"ok": True}


# ---------- overview ----------

def overview(db: Session, user: User, now: datetime | None = None) -> dict:
    queues = list_queues(db, user, now)
    reminders = [q for q in queues if q["next"] and q["next"]["daysLeft"] is not None and q["next"]["daysLeft"] <= 30]
    return {
        "queues": queues,
        "reminders": reminders,
        "drafts": list_drafts(db, user),
        "connected": sorted(_connected_sources(db, user)),
        "mailEnabled": mailer.smtp_configured(),
        "autoApplySites": [p["id"] for p in public_policies() if p["autoApply"]],
    }


# ---------- chat ----------

_RATE: dict[str, list[float]] = {}


def _rate_limit(user: User, limit: int = 30) -> None:
    stamp = time.monotonic()
    recent = [t for t in _RATE.get(user.id, []) if stamp - t < 60]
    if len(recent) >= limit:
        raise BotError(429, "Lugn i stormen – vänta en minut och försök igen.")
    recent.append(stamp)
    _RATE[user.id] = recent


BUTTONS = {
    "queues": "Mina köer",
    "reminders": "Påminnelser",
    "missing": "Köer jag saknar",
    "matches": "Nya matchningar",
    "drafts": "Ansökningsutkast",
    "search": "Ändra sökning",
    "accounts": "Kopplade konton",
    "support": "Prata med support",
}
DEFAULT_BUTTONS = ["queues", "reminders", "missing", "matches", "drafts", "search"]


def _num(text: str) -> int | None:
    match = re.search(r"(\d[\d\s.]{0,8}\d|\d)\s*(k\b|tusen)?", text)
    if not match:
        return None
    raw = int(re.sub(r"[\s.]", "", match.group(1)))
    if match.group(2):
        raw *= 1000
    return raw


def parse_search_change(text: str) -> dict | None:
    folded = text.casefold()
    patch: dict = {}
    if re.search(r"(max|högst|under|hyra)", folded) and re.search(r"\d", folded) and ("kr" in folded or "hyra" in folded or "max" in folded):
        value = _num(folded)
        if value and 1000 <= value <= 60000:
            patch["maxRent"] = value
    floor = re.search(r"(?:våning|vån)\s*(\d{1,2})", folded) or re.search(r"(\d{1,2})\s*(?:tr|trappor)\b", folded)
    if floor:
        patch["minFloor"] = int(floor.group(1))
    rooms = re.search(r"(\d)\s*(?:rok|rum)\b", folded)
    if rooms and int(rooms.group(1)) <= 5:
        patch["roomsMin"] = int(rooms.group(1))
    return patch or None


def detect_intent(text: str) -> str | None:
    folded = text.casefold()
    rules = (
        ("password", ("lösenord", "losenord", "password")),
        ("bankid", ("bankid", "bank-id", "bank id")),
        ("qasa", ("qasa",)),
        ("support", ("människa", "support", "kundtjänst", "bugg", "fungerar inte", "funkar inte")),
        ("missing", ("saknar", "gå med", "ställa mig", "registrera", "skapa konto", "nytt konto", "vilka köer finns", "fler köer")),
        ("reminders", ("påminn", "förnya", "förnyelse", "går ut", "löper ut", "avgift", "deadline")),
        ("drafts", ("utkast", "ansökningstext", "skriv ansökan", "personligt brev", "ansök")),
        ("matches", ("match", "nya bostäder", "nya lägenheter", "lägenhet", "bostäder", "annons")),
        ("accounts", ("koppla", "kopplad", "inloggning", "logga in åt", "auto")),
        ("search", ("ändra sök", "sökning", "filter", "område", "maxhyra", "hyra", "våning")),
    )
    for intent, words in rules:
        if any(word in folded for word in words):
            return intent
    if re.search(r"\bkö(?:n|er|erna|plats|platser|tid|dagar|poäng)?\b", folded) or "poäng" in folded:
        return "queues"
    return None


def _queue_summary(queues: list[dict]) -> str:
    if not queues:
        return "Du har inga köer i Bostadsboten ännu. Lägg till de köer du står i, så håller jag koll på datumen."
    lines = [f"Du står i {len(queues)} {'kö' if len(queues) == 1 else 'köer'}."]
    upcoming = [q for q in queues if q["next"]]
    if upcoming:
        first = upcoming[0]
        days = first["next"]["daysLeft"]
        when = sv_date(date.fromisoformat(first["next"]["date"]))
        if days < 0:
            lines.append(f"{first['name']}: {first['next']['label'].lower()} skulle gjorts {when}. Kolla den nu.")
        else:
            lines.append(f"Närmast: {first['name']}, {first['next']['label'].lower()} senast {when} (om {days} {'dag' if days == 1 else 'dagar'}).")
    missing_dates = [q["name"] for q in queues if not q["next"]]
    if missing_dates:
        lines.append(f"Utan datum: {', '.join(missing_dates[:4])}. Lägg in datumet så kan jag påminna dig.")
    return " ".join(lines)


FIXED = {
    "password": "Jag ser aldrig dina lösenord. Du loggar in själv på hyresvärdens egen sida i ett säkert fönster, och jag får bara behålla inloggningen (sessionen) som sidan ger. Du kan ta bort kopplingen när du vill.",
    "bankid": "BankID godkänner du alltid själv i din egen app. Blixtbo kan inte legitimera dig och skickar aldrig vidare BankID. Jag påminner dig i god tid när en kö kräver det.",
    "qasa": "Qasa har ingen kö. Där skickar du själv meddelandet till hyresvärden. Jag kan skriva ett utkast som du kopierar, men jag skickar aldrig något på Qasa åt dig.",
    "missing": "Här är köerna du inte står i ännu. Du skapar kontot själv på den officiella sidan – länken går direkt dit. Lägg sedan till kön här så håller jag koll.",
    "matches": "Här är de senaste bostäderna som matchar din sökning. Jag kan göra ett ansökningsutkast som du skickar själv.",
    "drafts": "Här är dina ansökningsutkast. Kopiera texten, öppna annonsen och skicka själv. Markera sedan som skickad.",
    "search": "Vad vill du ändra? Skriv till exempel ”maxhyra 9000” eller ”våning 2”, eller välj nedan.",
    "accounts": "Kopplade konton: du loggar in själv på sidans egen inloggning och jag behåller bara sessionen, aldrig lösenordet. Automatiska ansökningar är avstängda på alla sidor tills en sida officiellt tillåter det.",
    "support": "Vill du prata med en människa? Skriv till support så svarar vi inom 24 timmar.",
}


def ai_fallback(text: str) -> str | None:
    from blixtbo.support import SupportError, complete_chat, llm_available

    if not llm_available():
        return None
    try:
        result = complete_chat([{"role": "user", "content": text[:1500]}])
    except SupportError:
        return None
    content = (result.get("content") or "").strip()
    return content[:1500] or None


def chat(db: Session, user: User, body: dict) -> dict:
    _rate_limit(user)
    text = _text(body.get("message"), 1000)
    action = _text(body.get("action"), 32)
    if action and action not in BUTTONS:
        raise BotError(400, "Okänt val.")
    if not text and not action:
        raise BotError(400, "Skriv något eller välj en knapp.")
    if text and FORBIDDEN_KEYS.search(text) and re.search(r"(mitt|är|:)\s*\S{6,}", text) and "lösenord" in text.casefold() and re.search(r"\d", text):
        # Looks like someone pasted a password. Do not echo it back and do not keep it.
        return {"intent": "password", "reply": "Skicka aldrig lösenord här. " + FIXED["password"], "buttons": DEFAULT_BUTTONS, "patch": None}
    intent = action or None
    patch = None
    if not intent:
        patch = parse_search_change(text)
        intent = "search" if patch else detect_intent(text)
    if intent in ("queues", "reminders"):
        queues = list_queues(db, user)
        if intent == "queues":
            reply = _queue_summary(queues)
        else:
            soon = [q for q in queues if q["next"] and q["next"]["daysLeft"] <= 30]
            reply = (
                f"{len(soon)} {'kö har' if len(soon) == 1 else 'köer har'} ett datum inom 30 dagar. Jag påminner dig 14, 7 och 1 dag innan."
                if soon
                else "Inget datum inom 30 dagar. Jag påminner dig 14, 7 och 1 dag innan varje datum du lagt in."
            )
            if not mailer.smtp_configured():
                reply += " Påminnelserna kommer under Notiser."
        return {"intent": intent, "reply": reply, "buttons": DEFAULT_BUTTONS, "patch": None}
    if intent == "search" and patch:
        parts = []
        if "maxRent" in patch:
            parts.append(f"maxhyra {patch['maxRent']:,} kr".replace(",", " "))
        if "minFloor" in patch:
            parts.append(f"lägst våning {patch['minFloor']}")
        if "roomsMin" in patch:
            parts.append(f"minst {patch['roomsMin']} rum")
        return {"intent": "search", "reply": f"Vill du ändra sökningen till {', '.join(parts)}? Tryck Spara.", "buttons": [], "patch": patch}
    if intent in FIXED:
        return {"intent": intent, "reply": FIXED[intent], "buttons": DEFAULT_BUTTONS if intent not in ("search",) else [], "patch": None}
    answer = ai_fallback(text)
    if answer:
        return {"intent": "ai", "reply": answer, "buttons": DEFAULT_BUTTONS, "patch": None}
    return {
        "intent": "unknown",
        "reply": "Det kan jag inte svara på än. Välj något nedan, eller skriv till support så svarar en människa.",
        "buttons": [*DEFAULT_BUTTONS, "support"],
        "patch": None,
    }


# ---------- account deletion ----------

def purge_bot(db: Session, user_id: str) -> None:
    for model in (BotQueue, BotDraft, BotConnectedAccount):
        db.query(model).filter_by(user_id=user_id).delete(synchronize_session=False)


# ---------- routes ----------

def _http(exc: BotError) -> HTTPException:
    return HTTPException(status_code=exc.status, detail=exc.detail)


def register(app, get_db, require_user) -> None:
    def run(fn, *args):
        try:
            return fn(*args)
        except BotError as exc:
            raise _http(exc) from exc

    @app.get("/bot/overview")
    def bot_overview(user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(overview, db, user)

    @app.post("/bot/queues")
    def bot_queue_create(body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(create_queue, db, user, body)

    @app.put("/bot/queues/{queue_id}")
    def bot_queue_update(queue_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(update_queue, db, user, queue_id, body)

    @app.delete("/bot/queues/{queue_id}")
    def bot_queue_delete(queue_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(delete_queue, db, user, queue_id)

    @app.get("/bot/drafts")
    def bot_drafts(user: User = Depends(require_user), db: Session = Depends(get_db)) -> list:
        return run(list_drafts, db, user)

    @app.post("/bot/drafts")
    def bot_draft_save(body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(save_draft, db, user, body)

    @app.put("/bot/drafts/{draft_id}")
    def bot_draft_update(draft_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(update_draft, db, user, draft_id, body)

    @app.delete("/bot/drafts/{draft_id}")
    def bot_draft_delete(draft_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(delete_draft, db, user, draft_id)

    @app.get("/bot/connected-accounts")
    def bot_accounts(user: User = Depends(require_user), db: Session = Depends(get_db)) -> list:
        return run(connected_accounts, db, user)

    @app.post("/bot/connected-accounts/{site_id}")
    def bot_account_grant(site_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(grant_request, db, user, site_id, body)

    @app.delete("/bot/connected-accounts/{site_id}")
    def bot_account_revoke(site_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(revoke_grant, db, user, site_id)

    @app.post("/bot/chat")
    def bot_chat(body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
        return run(chat, db, user, body)

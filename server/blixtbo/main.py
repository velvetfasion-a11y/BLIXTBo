import json
import secrets
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

import httpx
import pyotp
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, RedirectResponse, Response
from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from blixtbo import crypto, landlords, public_listings
from blixtbo.config import settings
from blixtbo.db import init_db, session
from blixtbo.jobs import accept_approval, build_apply_payload, credentials_from_body, session_cookie_from_body
from blixtbo.account import (
    CONFIRMATION,
    AccountError,
    FirebaseGateway,
    FirestoreGateway,
    StripeGateway,
    recent_enough,
    run_deletion,
    valid_uid,
)
from blixtbo.billing import allow_application, as_dict, client_secret_from_subscription, entitlement_from_event, entitlement_from_subscription, firebase_uid_from_event, is_stripe_secret_key, price_lookup_key, price_ore, resume_subscription, schedule_cancel, subscription_data, subscription_view
from blixtbo.custom_landlords import apply_mode, fetch_listings, keep_listing, rank_candidates, rank_listings, search_web
from blixtbo.matching import match_listing
from blixtbo.models import AuditLog, Job, LandlordLogin, Notice, User
from blixtbo.crypto import public_connection
import re as _re

EMAIL_RE = _re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

app = FastAPI(title="Blixtbo", docs_url=None, redoc_url=None)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:43123", "http://localhost:43123"],
    allow_methods=["POST", "PUT", "GET", "OPTIONS"],
    allow_headers=["*"],
)
serializer = URLSafeTimedSerializer(settings.app_secret, salt="blixtbo-session")
oauth_states: dict[str, str] = {}


def get_db():
    db = session()
    try:
        yield db
    finally:
        db.close()


def _bearer(request: Request) -> str | None:
    header = request.headers.get("authorization") or ""
    if header.lower().startswith("bearer "):
        token = header.split(" ", 1)[1].strip()
        return token or None
    return None


def user_from_firebase(request: Request, db: Session) -> User | None:
    """Map a Firebase ID token to the local user row. Swipes themselves live in Firestore."""
    if settings.data_backend != "firestore" and not settings.firebase_project_id:
        return None
    token = _bearer(request)
    if not token:
        body_token = None
    else:
        body_token = token
    if not body_token:
        return None
    try:
        from blixtbo.firebase_app import verify_id_token

        decoded = verify_id_token(body_token)
    except Exception:
        return None
    uid = str(decoded.get("uid") or "")
    email = str(decoded.get("email") or "").lower()
    if not uid or not email:
        return None
    provider = str((decoded.get("firebase") or {}).get("sign_in_provider") or "")
    # GB-54: an e-post/lösenord account counts only once Firebase has confirmed the address.
    # Otherwise anyone could type someone else's email and be matched to their row below.
    if provider == "password" and decoded.get("email_verified") is not True:
        return None
    def existing() -> User | None:
        found = db.query(User).filter_by(firebase_uid=uid).one_or_none()
        if found is None:
            found = db.query(User).filter_by(email=email).one_or_none()
        if found is None and sub:
            found = db.query(User).filter_by(google_sub=sub).one_or_none()
        return found

    def touch(found: User) -> None:
        found.firebase_uid = uid
        if decoded.get("name") and not found.name:
            found.name = str(decoded.get("name"))

    sub = str(decoded.get("sub") or uid)
    user = existing()
    if user is None:
        method = "email" if provider == "password" else "apple" if provider == "apple.com" else "google"
        user = User(email=email, name=str(decoded.get("name") or ""), google_sub=sub, auth_method=method, firebase_uid=uid)
        db.add(user)
    else:
        touch(user)
    try:
        db.commit()
    except IntegrityError:
        # First sign-in fires several API calls at once; another request created the row first.
        db.rollback()
        user = existing()
        if user is None:
            raise
        touch(user)
        db.commit()
    return user


def current_user(request: Request, db: Session = Depends(get_db)) -> User | None:
    firebase_user = user_from_firebase(request, db)
    if firebase_user is not None:
        return firebase_user
    raw = request.cookies.get("blixtbo")
    if not raw:
        return None
    try:
        data = serializer.loads(raw, max_age=60 * 60 * 24 * 14)
    except BadSignature:
        return None
    return db.get(User, data.get("uid"))


def require_user(user: User | None = Depends(current_user)) -> User:
    if user is None:
        raise HTTPException(status_code=401)
    return user


def require_owner(request: Request, db: Session = Depends(get_db)) -> User:
    user = user_from_firebase(request, db) if settings.data_backend == "firestore" else current_user(request, db)
    owner = (settings.owner_google_email or "").lower()
    if user is None or not owner or user.email.lower() != owner or not request.cookies.get("blixtbo_totp"):
        raise HTTPException(status_code=404)
    return user


def audit(db: Session, email: str, action: str, target: str = "") -> None:
    db.add(AuditLog(actor_email=email, action=action, target=target))
    db.commit()


@app.on_event("startup")
def startup() -> None:
    init_db()
    if settings.data_backend != "firestore":
        return
    try:
        from blixtbo.firebase_app import firestore_client

        firestore_client().collection("config").document("landlords").collection("sources").document("homeq").set(
            {
                "applicationLimit": 5,
                "plusLimit": 10,
                "plusPriceKr": 349,
                "plusUrl": "https://www.homeq.se/plus",
            },
            merge=True,
        )
    except Exception as exc:
        print(f"blixtbo firestore seed skipped: {exc}", flush=True)


@app.get("/health")
def health() -> dict:
    return {"ok": True}


@app.post("/telemetry/client-error")
def client_error(body: dict, request: Request) -> dict:
    """The web app reports uncaught browser errors here (no user data). Rate limited per IP."""
    from blixtbo.telemetry import record

    ip = request.headers.get("x-real-ip") or (request.client.host if request.client else "")
    record(body, ip)
    return {"ok": True}


def _write_entitlement(uid: str, entitlement: dict) -> None:
    if not uid or settings.data_backend != "firestore":
        return
    from blixtbo.firebase_app import firestore_client

    firestore_client().collection("users").document(uid).collection("billing").document("entitlement").set(entitlement, merge=True)


def _stripe():
    import stripe

    if not is_stripe_secret_key(settings.stripe_secret_key):
        raise HTTPException(status_code=503, detail="Stripe-nyckeln är ogiltig.")
    stripe.api_key = settings.stripe_secret_key
    return stripe


def _customer_for(stripe, user: User):
    found = stripe.Customer.search(query=f"metadata['firebaseUid']:'{user.firebase_uid}'", limit=1)
    if found.data:
        return found.data[0]
    return stripe.Customer.create(email=user.email or None, metadata={"firebaseUid": user.firebase_uid})


def _ensure_price(stripe) -> str:
    if settings.stripe_price_id:
        return settings.stripe_price_id
    key = price_lookup_key()
    existing = stripe.Price.list(lookup_keys=[key], active=True, limit=1)
    if existing.data:
        return existing.data[0].id
    product = stripe.Product.create(name="Blixtbo Premium")
    price = stripe.Price.create(
        product=product.id,
        unit_amount=price_ore(),
        currency="sek",
        recurring={"interval": "month"},
        lookup_key=key,
    )
    return price.id


@app.post("/billing/subscribe")
def billing_subscribe(request: Request, db: Session = Depends(get_db)) -> dict:
    user = user_from_firebase(request, db)
    if user is None or not user.firebase_uid:
        raise HTTPException(status_code=401, detail="Logga in med Google först.")
    stripe = _stripe()
    customer = _customer_for(stripe, user)
    existing = _reusable_subscription(stripe, customer.id)
    if existing is not None:
        subscription = existing
    else:
        price_id = _ensure_price(stripe)
        subscription = stripe.Subscription.create(
            customer=customer.id,
            items=[{"price": price_id}],
            payment_behavior="default_incomplete",
            payment_settings={"save_default_payment_method": "on_subscription"},
            expand=["pending_setup_intent", "latest_invoice.payment_intent"],
            **subscription_data(user.firebase_uid),
        )
    raw = subscription.to_dict() if hasattr(subscription, "to_dict") else subscription
    try:
        secret, intent_type = client_secret_from_subscription(raw)
    except ValueError:
        raise HTTPException(status_code=502, detail="Stripe gav ingen client_secret.")
    return {"clientSecret": secret, "intentType": intent_type, "subscriptionId": raw.get("id")}


@app.get("/billing/entitlement")
def billing_entitlement(request: Request, db: Session = Depends(get_db)) -> dict:
    user = user_from_firebase(request, db)
    if user is None or not user.firebase_uid:
        raise HTTPException(status_code=401, detail="Logga in med Google först.")
    if settings.data_backend == "firestore":
        from blixtbo.firebase_app import firestore_client

        snap = firestore_client().collection("users").document(user.firebase_uid).collection("billing").document("entitlement").get()
        if snap.exists:
            return snap.to_dict() or {"plan": "free", "status": "free"}
    return {"plan": "free", "status": "free", "autoApply": False}


def _reusable_subscription(stripe, customer_id: str):
    listed = stripe.Subscription.list(customer=customer_id, status="all", limit=10)
    for item in listed.data:
        status = str(getattr(item, "status", "") or item.get("status") or "")
        if status == "past_due":
            raise HTTPException(status_code=409, detail="Din senaste betalning gick inte igenom. Byt kort under Inställningar, Prenumeration.")
        if status not in ("incomplete", "active", "paused"):
            continue
        full = stripe.Subscription.retrieve(
            item.id,
            expand=["pending_setup_intent", "latest_invoice.payment_intent"],
        )
        raw = full.to_dict() if hasattr(full, "to_dict") else full
        if raw.get("pending_setup_intent") or status == "incomplete":
            return raw
        raise HTTPException(status_code=409, detail="Du har redan Premium.")
    return None


def _subscription_for(user: User):
    stripe, raw = _subscription_state(user)
    if raw is None:
        raise HTTPException(status_code=404, detail="Ingen prenumeration.")
    return stripe, raw


def _subscription_state(user: User):
    stripe = _stripe()
    if not user.firebase_uid:
        return stripe, None
    customers = stripe.Customer.search(query=f"metadata['firebaseUid']:'{user.firebase_uid}'", limit=1)
    data = getattr(customers, "data", None) or []
    if not data:
        return stripe, None
    first = data[0]
    customer_id = first.id if hasattr(first, "id") else first["id"]
    listed = stripe.Subscription.list(customer=customer_id, status="all", limit=10)
    chosen = None
    fallback = None
    for item in getattr(listed, "data", None) or []:
        raw = as_dict(item)
        fallback = fallback or raw
        if str(raw.get("status") or "") in ("active", "paused", "past_due", "incomplete"):
            chosen = raw
            break
    return stripe, chosen or fallback


def _store_subscription(uid: str, raw: dict) -> dict:
    view = subscription_view(raw)
    entitlement = entitlement_from_subscription(raw)
    _write_entitlement(uid, entitlement)
    return view


def _billing_user(request: Request, db: Session) -> User:
    user = user_from_firebase(request, db)
    if user is None or not user.firebase_uid:
        raise HTTPException(status_code=401, detail="Logga in med Google först.")
    return user


@app.get("/billing/subscription")
def billing_subscription(request: Request, db: Session = Depends(get_db)) -> dict:
    user = _billing_user(request, db)
    _stripe_client, raw = _subscription_state(user)
    return subscription_view(raw)


@app.post("/billing/pause")
def billing_pause(request: Request, db: Session = Depends(get_db)) -> dict:
    user = _billing_user(request, db)
    stripe, subscription = _subscription_for(user)
    updated = stripe.Subscription.modify(subscription["id"], pause_collection={"behavior": "void"})
    raw = as_dict(updated)
    if not raw.get("pause_collection"):
        raw = {**raw, "pause_collection": {"behavior": "void"}}
    return _store_subscription(user.firebase_uid, raw)


@app.post("/billing/resume")
def billing_resume(request: Request, db: Session = Depends(get_db)) -> dict:
    user = _billing_user(request, db)
    stripe, subscription = _subscription_for(user)
    updated = resume_subscription(stripe, subscription)
    return _store_subscription(user.firebase_uid, updated)


@app.post("/billing/cancel")
def billing_cancel(request: Request, db: Session = Depends(get_db)) -> dict:
    """Schedule the end. Access remains until the period ends, and a repeat call is a no-op."""
    user = _billing_user(request, db)
    stripe, subscription = _subscription_state(user)
    if subscription is None:
        return subscription_view(None)
    updated = schedule_cancel(stripe, subscription)
    return _store_subscription(user.firebase_uid, updated)


@app.post("/billing/withdraw")
def billing_withdraw(request: Request, db: Session = Depends(get_db)) -> dict:
    """Ångerrätt (14 days). Ends Premium now and refunds what was charged, as /villkor promises."""
    from blixtbo.billing import within_withdrawal

    user = _billing_user(request, db)
    stripe, subscription = _subscription_state(user)
    if subscription is None or str(subscription.get("status") or "") in ("canceled", "incomplete_expired"):
        raise HTTPException(status_code=404, detail="Det finns ingen aktiv prenumeration att ångra.")
    if not within_withdrawal(subscription):
        raise HTTPException(status_code=409, detail="Ångerfristen på 14 dagar har gått ut. Du kan fortfarande säga upp till periodens slut.")
    refunded = 0
    invoices = stripe.Invoice.list(subscription=subscription["id"], status="paid", limit=10)
    for invoice in getattr(invoices, "data", None) or []:
        inv = as_dict(invoice)
        if int(inv.get("amount_paid") or 0) <= 0:
            continue
        intent = inv.get("payment_intent")
        intent_id = intent if isinstance(intent, str) else (intent or {}).get("id")
        if not intent_id:
            continue
        try:
            refund = stripe.Refund.create(payment_intent=intent_id, reason="requested_by_customer", metadata={"firebaseUid": user.firebase_uid, "why": "angerratt"})
            refunded += int(as_dict(refund).get("amount") or 0)
        except Exception as exc:  # already refunded, or the charge cannot be refunded
            print(f"withdraw refund skipped: {type(exc).__name__}", flush=True)
    ended = as_dict(stripe.Subscription.cancel(subscription["id"]))
    view = _store_subscription(user.firebase_uid, ended)
    db.add(AuditLog(actor_email=user.email or user.id, action="billing_withdraw", target=f"refunded_ore={refunded}"))
    db.commit()
    return {**view, "refundedKr": refunded // 100}


@app.post("/billing/portal")
def billing_portal(request: Request, db: Session = Depends(get_db)) -> dict:
    """Stripe's customer portal: receipts and card. Needs the portal to be switched on in the Stripe Dashboard."""
    user = _billing_user(request, db)
    stripe = _stripe()
    customers = stripe.Customer.search(query=f"metadata['firebaseUid']:'{user.firebase_uid}'", limit=1)
    data = getattr(customers, "data", None) or []
    if not data:
        raise HTTPException(status_code=404, detail="Du har inga betalningar hos oss ännu.")
    base = (settings.public_app_url or "https://blixtbo.se").rstrip("/")
    try:
        portal = stripe.billing_portal.Session.create(customer=data[0]["id"], return_url=f"{base}/installningar/prenumeration", locale="sv")
    except Exception as exc:
        print(f"billing portal unavailable: {type(exc).__name__}", flush=True)
        raise HTTPException(status_code=503, detail="Kvitton och kortbyte går inte att öppna just nu. Skriv till support@blixtbo.se så hjälper vi dig.")
    return {"url": as_dict(portal).get("url") or getattr(portal, "url", "")}


def build_gateways():
    return StripeGateway(), FirebaseGateway(), FirestoreGateway()


@app.post("/account/delete")
def account_delete(body: dict, request: Request, db: Session = Depends(get_db)):
    token = _bearer(request)
    if not token:
        raise HTTPException(status_code=401, detail="Logga in igen.")
    try:
        from blixtbo.firebase_app import verify_id_token

        decoded = verify_id_token(token)
    except Exception:
        raise HTTPException(status_code=401, detail="Ogiltig inloggning.")
    uid = str(decoded.get("uid") or "")
    if not valid_uid(uid):
        raise HTTPException(status_code=401, detail="Ogiltig inloggning.")
    confirm = str((body or {}).get("confirm") or "").strip()
    if confirm != CONFIRMATION:
        raise HTTPException(status_code=400, detail="Skriv RADERA för att bekräfta.")
    scope = str((body or {}).get("scope") or "")
    if not recent_enough(int(decoded.get("auth_time") or 0), time.time()):
        raise HTTPException(status_code=401, detail="recent-login-required")
    stripe, firebase, firestore = build_gateways()
    try:
        result = run_deletion(
            db,
            uid=uid,
            email=str(decoded.get("email") or "").lower(),
            scope=scope,
            stripe=stripe,
            firebase=firebase,
            firestore=firestore,
        )
    except AccountError as exc:
        raise HTTPException(status_code=exc.status, detail=exc.detail)
    response = JSONResponse(result)
    if scope in ("account", "erasure"):
        response.delete_cookie("blixtbo")
        response.delete_cookie("blixtbo_totp")
    return response


@app.post("/billing/webhook")
async def billing_webhook(request: Request) -> dict:
    stripe = _stripe()
    payload = await request.body()
    signature = request.headers.get("stripe-signature", "")
    if not settings.stripe_webhook_secret:
        raise HTTPException(status_code=503, detail="STRIPE_WEBHOOK_SECRET saknas.")
    try:
        event = stripe.Webhook.construct_event(payload, signature, settings.stripe_webhook_secret)
    except Exception:
        raise HTTPException(status_code=400, detail="Ogiltig webhook.")
    entitlement = entitlement_from_event(event)
    uid = firebase_uid_from_event(event)
    kind = str(event.get("type") or "")
    if uid and kind.startswith("customer.subscription.") and kind != "customer.subscription.deleted":
        # Events can arrive out of order. Write what the subscription looks like now, not what the event said.
        sub_id = ((event.get("data") or {}).get("object") or {}).get("id")
        try:
            if sub_id:
                entitlement = entitlement_from_subscription(as_dict(stripe.Subscription.retrieve(sub_id)))
        except Exception as exc:
            print(f"webhook refetch failed: {type(exc).__name__}", flush=True)
    if entitlement and uid:
        _write_entitlement(uid, entitlement)
    return {"ok": True}


@app.post("/custom-landlords/discover")
def discover_landlord(body: dict) -> dict:
    name = str(body.get("name") or "").strip()
    if len(name) < 2:
        raise HTTPException(status_code=400, detail="Skriv ett namn.")
    city = str(body.get("city") or "").strip()
    kind = str(body.get("kind") or "").strip()
    website = str(body.get("websiteUrl") or "").strip()
    if website:
        candidates = [{"url": website, "title": name, "snippet": "Adress som du skrev in"}]
    else:
        candidates = search_web(name, city, kind)
    ranked = rank_candidates(name, city, kind, candidates)
    return {"candidates": ranked[:5]}


@app.post("/custom-landlords/listings")
def custom_listings(body: dict) -> dict:
    url = str(body.get("url") or "").strip()
    if not url:
        raise HTTPException(status_code=400, detail="En adress saknas.")
    found, error = fetch_listings(url)
    if error:
        raise HTTPException(status_code=400, detail=error)
    filters = body.get("filters") or {}
    kept = [item for item in found if keep_listing(item, filters)]
    profile = body.get("profile") or {}
    profile_text = " ".join(str(profile.get(key) or "") for key in ("occupation", "letter", "currentCity", "city"))
    mode = apply_mode(url)
    return {"applyMode": mode, "listings": rank_listings(profile_text, kept)}


@app.post("/auth/firebase")
def firebase_session(request: Request, db: Session = Depends(get_db)) -> JSONResponse:
    """End-user Google sign-in is Firebase Auth. The bearer token links that user to the API."""
    user = user_from_firebase(request, db)
    if user is None or not user.firebase_uid:
        raise HTTPException(status_code=401, detail="Ogiltig Firebase-inloggning.")
    response = JSONResponse({"ok": True, "uid": user.firebase_uid})
    response.set_cookie("blixtbo", serializer.dumps({"uid": user.id}), httponly=True, secure=True, samesite="lax", max_age=60 * 60 * 24 * 14)
    return response


@app.get("/auth/google/start")
def google_start() -> RedirectResponse:
    state = secrets.token_urlsafe(24)
    oauth_states[state] = "google"
    query = urlencode(
        {
            "client_id": settings.google_client_id,
            "redirect_uri": settings.google_redirect_uri,
            "response_type": "code",
            "scope": "openid email profile",
            "state": state,
            "prompt": "select_account",
        }
    )
    return RedirectResponse("https://accounts.google.com/o/oauth2/v2/auth?" + query)


@app.get("/auth/google/callback")
def google_callback(code: str, state: str, db: Session = Depends(get_db)) -> RedirectResponse:
    if oauth_states.pop(state, None) != "google":
        raise HTTPException(status_code=400, detail="Ogiltig inloggning.")
    token = httpx.post(
        "https://oauth2.googleapis.com/token",
        data={
            "code": code,
            "client_id": settings.google_client_id,
            "client_secret": settings.google_client_secret,
            "redirect_uri": settings.google_redirect_uri,
            "grant_type": "authorization_code",
        },
        timeout=20,
    )
    token.raise_for_status()
    profile = httpx.get(
        "https://www.googleapis.com/oauth2/v3/userinfo",
        headers={"Authorization": f"Bearer {token.json()['access_token']}"},
        timeout=20,
    )
    profile.raise_for_status()
    info = profile.json()
    email = (info.get("email") or "").lower()
    user = db.query(User).filter_by(email=email).one_or_none()
    if user is None:
        user = User(email=email, name=info.get("name") or "", google_sub=info.get("sub"), auth_method="google")
        db.add(user)
        db.commit()
    cookie = serializer.dumps({"uid": user.id})
    response = RedirectResponse(settings.public_url + "/")
    response.set_cookie("blixtbo", cookie, httponly=True, secure=True, samesite="lax", max_age=60 * 60 * 24 * 14)
    return response


@app.post("/auth/email/start")
def email_start(body: dict, db: Session = Depends(get_db)) -> dict:
    email = str(body.get("email") or "").strip().lower()
    if "@" not in email:
        raise HTTPException(status_code=400, detail="Ogiltig e-post.")
    code = f"{secrets.randbelow(1000000):06d}"
    # No paid mail provider. The code is stored hashed by keeping only a signed token.
    token = serializer.dumps({"email": email, "code": code})
    print(f"blixtbo email code for {email}: {code}", flush=True)
    return {"sent": True, "token": token}


@app.post("/auth/email/verify")
def email_verify(body: dict, db: Session = Depends(get_db)) -> JSONResponse:
    try:
        data = serializer.loads(str(body.get("token") or ""), max_age=600)
    except BadSignature:
        raise HTTPException(status_code=400, detail="Koden har gått ut.")
    if str(body.get("code") or "") != data.get("code"):
        raise HTTPException(status_code=400, detail="Fel kod.")
    email = data["email"]
    user = db.query(User).filter_by(email=email).one_or_none()
    if user is None:
        user = User(email=email, name=str(body.get("name") or ""), auth_method="email")
        db.add(user)
        db.commit()
    response = JSONResponse({"ok": True})
    response.set_cookie("blixtbo", serializer.dumps({"uid": user.id}), httponly=True, secure=True, samesite="lax")
    return response


@app.post("/match")
def match(body: dict, user: User = Depends(require_user)) -> dict:
    return match_listing(body.get("profile") or {}, body.get("listing") or {})


@app.post("/connections/{source_id}/approve")
def approve(source_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    from blixtbo.account_steps import for_login

    site = landlords.landlord(source_id)
    if site is None:
        raise HTTPException(status_code=404, detail="Den hyresvärden finns inte.")
    existing = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if existing is not None and existing.status == "active":
        return {"queued": False, "source_id": source_id, "job_id": "", "step": for_login(existing)}
    running = (
        db.query(Job)
        .filter(Job.user_id == user.id, Job.source_id == source_id, Job.kind == "create_account", Job.status == "queued")
        .first()
    )
    if running is not None:
        return {"queued": True, "source_id": source_id, "job_id": running.id, "step": for_login(existing)}
    method = str(body.get("method") or user.auth_method)
    purpose = str(body.get("purpose") or "create_account")
    # The address the user sees in the sheet is the one registered at the landlord (GB-53).
    email = str(body.get("email") or user.email).strip()
    if not EMAIL_RE.match(email) or len(email) > 320:
        raise HTTPException(status_code=400, detail="Skriv en giltig e-postadress.")
    sealed = ""
    password = body.get("password")
    if password not in (None, ""):
        if not isinstance(password, str) or len(password) < 8 or len(password) > 200:
            raise HTTPException(status_code=400, detail="Välj ett lösenord med minst 8 tecken.")
        try:
            sealed = crypto.seal_credentials({"username": email, "password": password})
        except RuntimeError:
            raise HTTPException(status_code=503, detail="Lösenordet kan inte tas emot just nu. Inget är skapat.")
        except ValueError:
            raise HTTPException(status_code=400, detail="Lösenordet kunde inte tas emot. BankID tas inte emot.")
    job = accept_approval(db, user, source_id, method, purpose, sealed, email)
    db.commit()
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    return {"queued": True, "source_id": source_id, "job_id": job.id, "step": for_login(login)}


@app.post("/connections/{source_id}/reset")
def reset_connection(source_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """"Skapa nytt konto istället": forget a connection that is not working. Never touches an active one."""
    if landlords.landlord(source_id) is None:
        raise HTTPException(status_code=404, detail="Den hyresvärden finns inte.")
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if login is not None and login.status == "active":
        raise HTTPException(status_code=409, detail="Kontot är kopplat och fungerar. Koppla bort det under Hyresvärdar först.")
    waiting = (
        db.query(Job)
        .filter(Job.user_id == user.id, Job.source_id == source_id, Job.status.in_(("waiting_user", "waiting_bankid")))
        .all()
    )
    for job in waiting:
        job.status = "done"
        job.payload = "{}"
        job.last_error = (job.last_error or "") + ":reset" if job.last_error else "reset"
    if login is not None:
        db.delete(login)
        from blixtbo.credentials import forget_credential

        forget_credential(getattr(user, "firebase_uid", None), source_id)
    db.commit()
    return {"ok": True, "source_id": source_id}


_EMAIL_CHECKS: dict[str, list[float]] = {}


@app.post("/connections/{source_id}/email-check")
def email_check(source_id: str, body: dict, user: User = Depends(require_user)) -> dict:
    """GB-53b: before "Skapa konto", ask the landlord's own public check if the email already has an account.
    registered: true | false | null (null = could not tell; creation still re-checks)."""
    if landlords.landlord(source_id) is None:
        raise HTTPException(status_code=404, detail="Den hyresvärden finns inte.")
    email = str((body or {}).get("email") or "").strip()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=422, detail="Skriv en giltig e-postadress.")
    now = time.time()
    recent = [stamp for stamp in _EMAIL_CHECKS.get(user.id, []) if now - stamp < 60]
    if len(recent) >= 4:
        return {"registered": None, "limited": True}
    _EMAIL_CHECKS[user.id] = recent + [now]
    return {"registered": landlords.email_registered(source_id, email)}


@app.post("/connections/{source_id}/disconnect")
def disconnect_connection(source_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """"Koppla från": forget the saved login (any status) here and in the Firestore mirror. Nothing is sent to the landlord."""
    if landlords.landlord(source_id) is None:
        raise HTTPException(status_code=404, detail="Den hyresvärden finns inte.")
    open_jobs = (
        db.query(Job)
        .filter(Job.user_id == user.id, Job.source_id == source_id, Job.status.in_(("queued", "waiting_user", "waiting_bankid")))
        .all()
    )
    for job in open_jobs:
        job.status = "done"
        job.payload = "{}"
        job.last_error = (job.last_error + ":disconnected") if job.last_error else "disconnected"
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if login is not None:
        db.delete(login)
    from blixtbo.credentials import forget_credential

    forget_credential(getattr(user, "firebase_uid", None), source_id)
    db.commit()
    return {"ok": True, "source_id": source_id, "closed_jobs": len(open_jobs)}


@app.get("/connections/{source_id}/jobs/{job_id}")
def connection_job(source_id: str, job_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """working | connected | needs_step | failed, read from the same row the worker writes."""
    from blixtbo.account_steps import for_login, step_for

    job = db.query(Job).filter_by(id=job_id, user_id=user.id, source_id=source_id).one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Försöket finns inte.")
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if job.status == "queued":
        step = step_for(source_id, "creating" if job.kind == "create_account" else "pending", None, login.username if login else user.email)
        if job.kind != "create_account":
            step["title"] = f"Kontrollerar hos {landlords.landlord_name(source_id)}…"
            step["body"] = "Det tar oftast några sekunder."
        return {"job_id": job.id, "kind": job.kind, **step}
    step = for_login(login)
    if job.status == "failed" and step["state"] in ("working", "connected", "none"):
        step = step_for(source_id, "needs_user", job.last_error if job.last_error in ("rate_limited", "unreachable") else "failed", login.username if login else user.email)
    return {"job_id": job.id, "kind": job.kind, **step}


@app.post("/connections/{source_id}/code")
def email_code(source_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    code = "".join(ch for ch in str((body or {}).get("code") or "") if ch.isdigit())
    if not 4 <= len(code) <= 8:
        raise HTTPException(status_code=400, detail="Skriv de sex siffrorna från mejlet.")
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if login is None or not login.secret_ciphertext:
        raise HTTPException(status_code=409, detail="Det finns inget konto att bekräfta än.")
    job = Job(user_id=user.id, source_id=source_id, kind="verify_email", payload=json.dumps({"code": code}))
    db.add(job)
    db.commit()
    return {"queued": True, "source_id": source_id, "job_id": job.id}


@app.post("/connections/{source_id}/credentials")
def save_credentials(source_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """Seal the password with the worker public key. This process cannot open it."""
    site = landlords.landlord(source_id)
    if site is None or not site.accepts_password:
        raise HTTPException(status_code=400, detail="Den här hyresvärden tar inte emot ett lösenord här.")
    try:
        secret = credentials_from_body(body)
        sealed = crypto.seal_credentials(secret)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="Inloggningen kan inte sparas just nu.")
    except ValueError:
        raise HTTPException(status_code=400, detail="Skriv användarnamn och lösenord. BankID tas inte emot.")
    secret["password"] = ""
    job = Job(user_id=user.id, source_id=source_id, kind="store_credentials", payload=json.dumps({"sealed": sealed}))
    db.add(job)
    db.commit()
    return {"queued": True, "source_id": source_id, "job_id": job.id}


@app.post("/connections/{source_id}/resume")
def resume_connection(source_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    if landlords.landlord(source_id) is None:
        raise HTTPException(status_code=404, detail="Den hyresvärden finns inte.")
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if login is None or not login.secret_ciphertext:
        raise HTTPException(status_code=409, detail="Ingen inloggning är sparad.")
    job = Job(user_id=user.id, source_id=source_id, kind="renew", payload=json.dumps({"source_id": source_id}))
    db.add(job)
    db.commit()
    return {"queued": True, "source_id": source_id, "job_id": job.id}


@app.post("/connections/{source_id}/session")
def save_session(source_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    if not landlords.accepts_cookie(source_id):
        raise HTTPException(status_code=400, detail="Den här hyresvärden tar inte emot en session.")
    try:
        cookie = session_cookie_from_body(body)
        sealed = crypto.seal_cookie(cookie)
    except RuntimeError:
        raise HTTPException(status_code=503, detail="Sessionen kan inte sparas just nu.")
    except ValueError:
        raise HTTPException(status_code=400, detail="Bara hyresvärdens session tas emot. BankID sparas inte.")
    recent = datetime.now(timezone.utc) - timedelta(seconds=60)
    tries = (
        db.query(Job)
        .filter(Job.user_id == user.id, Job.source_id == source_id, Job.kind == "store_session", Job.run_at >= recent)
        .count()
    )
    if tries >= 6:
        raise HTTPException(status_code=429, detail="Vänta en minut innan du försöker igen.")
    job = Job(user_id=user.id, source_id=source_id, kind="store_session", payload=json.dumps({"sealed": sealed}))
    db.add(job)
    db.commit()
    # Nothing is connected yet. The worker checks the session first; poll session_status.
    return {"queued": True, "status": "pending", "source_id": source_id, "job_id": job.id}


SESSION_MESSAGES = {
    "session_invalid": "Du verkar inte vara inloggad hos hyresvärden med den här sessionen. Logga in där, kopiera sessionen igen och försök på nytt. Inget är kopplat.",
    "session_unavailable": "Vi kunde inte kontrollera sessionen hos hyresvärden just nu. Inget är kopplat. Försök igen om en stund.",
    "session_unsupported": "Den här hyresvärden kan inte kontrollera en inklistrad session än. Inget är kopplat.",
}


PARTIAL_MESSAGES = {
    "needs_email": "Du är inloggad. Bekräfta e-posten från hyresvärden så är allt klart.",
    "needs_identity": "Du är inloggad. Hyresvärden vill att du verifierar dig med BankID på din egen enhet. Blixtbo ser inte ditt BankID.",
}


@app.get("/connections/{source_id}/session/{job_id}")
def session_status(source_id: str, job_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """pending | verified | invalid. verified only after the landlord confirmed the login."""
    job = db.query(Job).filter(Job.id == job_id, Job.user_id == user.id, Job.source_id == source_id, Job.kind.in_(("store_session", "store_live_session"))).one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Kontrollen finns inte.")
    if job.status == "done" and not job.last_error:
        return {"status": "verified", "source_id": source_id, "message": "Du är inloggad. Sessionen är kontrollerad och sparad."}
    if job.status == "done" and job.last_error in ("needs_email", "needs_identity"):
        # Connected, and the landlord wants one more step (HomeQ: e-mail code, BankID on the user's own device).
        return {"status": "verified", "partial": job.last_error, "source_id": source_id, "message": PARTIAL_MESSAGES[job.last_error]}
    if job.status in ("failed", "done"):
        code = job.last_error if job.last_error in SESSION_MESSAGES else "session_unavailable"
        return {"status": "invalid", "code": code, "source_id": source_id, "message": SESSION_MESSAGES[code]}
    return {"status": "pending", "source_id": source_id}


@app.put("/connections/{source_id}/fee-due")
def set_fee_due(source_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """The user types the queue-fee date. We never guess it and we never pay it."""
    from blixtbo.keepalive import effective_strategy, parse_fee_date

    if effective_strategy(source_id) != "fee_reminder":
        raise HTTPException(status_code=400, detail="Den här hyresvärden har ingen köavgift att påminna om.")
    try:
        due = parse_fee_date((body or {}).get("date"))
    except ValueError:
        raise HTTPException(status_code=400, detail="Skriv datumet som ÅÅÅÅ-MM-DD.")
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if login is None:
        raise HTTPException(status_code=404, detail="Ingen koppling.")
    login.fee_due_at = due
    login.keepalive_state = "fee_due"
    db.commit()
    return public_connection(login)


@app.get("/connections")
def list_connections(user: User = Depends(require_user), db: Session = Depends(get_db)) -> list:
    from blixtbo.keepalive import effective_strategy, latest_notice_title

    rows = db.query(LandlordLogin).filter_by(user_id=user.id).all()
    views = []
    for row in rows:
        view = public_connection(row)
        view["keepalive_strategy"] = effective_strategy(row.source_id, row)
        if row.status != "active":
            from blixtbo.account_steps import for_login

            view["step"] = for_login(row)
        notice = latest_notice_title(db, user.id, row.source_id)
        if notice:
            view["keepalive_notice"] = notice
        views.append(view)
    return views


@app.get("/notices")
def list_notices(user: User = Depends(require_user), db: Session = Depends(get_db)) -> list:
    rows = db.query(Notice).filter_by(user_id=user.id).order_by(Notice.created_at.desc()).limit(50).all()
    return [
        {
            "id": row.id,
            "kind": row.kind,
            "title": row.title,
            "body": row.body,
            "read": row.read,
            "at": row.created_at.isoformat() if row.created_at else None,
            "action_label": row.action_label or "",
            "action_href": row.action_href or "",
            "secondary_label": row.secondary_label or "",
            "secondary_href": row.secondary_href or "",
        }
        for row in rows
    ]


@app.get("/listings")
def listings(request: Request) -> dict:
    """Filtered, sorted listings for the whole country. Filters and sort come from the query string
    (see listing_index.Query); no query means everything, newest relevance first."""
    from blixtbo import listing_index
    from blixtbo.db import SessionLocal

    query = listing_index.Query.from_params(request.query_params)
    client = public_listings_client()
    try:
        index = public_listings.snapshot_index(client, SessionLocal)
    finally:
        client.close()
    limit = request.query_params.get("limit")
    items, total = index.search(query, limit=int(limit) if (limit or "").isdigit() else None, offset=int(request.query_params.get("offset") or 0) if (request.query_params.get("offset") or "").isdigit() else 0)
    return {"listings": items, "total": total, "sort": query.sort, "facets": index.facets()}


@app.get("/listings/count")
def listings_count(request: Request) -> dict:
    """Matching listings for a set of filters, without the listings. Drives the live count in the filter sheet."""
    from blixtbo import listing_index
    from blixtbo.db import SessionLocal

    query = listing_index.Query.from_params(request.query_params)
    client = public_listings_client()
    try:
        index = public_listings.snapshot_index(client, SessionLocal)
    finally:
        client.close()
    return {"total": index.count(query), "all": index.n}


@app.get("/geo/kommuner")
def geo_kommuner() -> dict:
    """All 290 kommuner (SCB codes and names) with their län and centre, for the location picker."""
    from blixtbo import geo

    return {
        "lan": geo.lan_list(),
        "kommuner": [{"code": k["code"], "name": k["name"], "lanCode": k["lan"], "lat": k["lat"], "lon": k["lon"], "centre": k["centre"]} for k in geo.kommuner()],
    }


def public_listings_client():
    factory = getattr(landlords, "_client_factory", None)
    if factory is not None:
        return factory("listings")
    return httpx.Client(timeout=20.0, follow_redirects=False)


def _application_entitlement(user: User) -> dict | None:
    if settings.data_backend != "firestore" or not user.firebase_uid:
        return None
    try:
        from blixtbo.keepalive import read_entitlement

        return read_entitlement(user.firebase_uid)
    except Exception:
        return None


def applications_sent(db: Session, user_id: str, exclude_job_id: str | None = None) -> int:
    query = db.query(Job).filter(Job.user_id == user_id, Job.kind == "apply", Job.status.notin_(("failed", "cancelled")))
    if exclude_job_id:
        query = query.filter(Job.id != exclude_job_id)
    return query.count()


def _application_allowed(db: Session, user: User, exclude_job_id: str | None = None) -> bool:
    return allow_application(applications_sent(db, user.id, exclude_job_id), _application_entitlement(user))


@app.post("/listings/{listing_id}/apply")
def apply(listing_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    source_id = str(body.get("source_id") or "")
    site = landlords.landlord(source_id)
    if site is None:
        raise HTTPException(status_code=404, detail="Den hyresvärden finns inte.")
    login = db.query(LandlordLogin).filter_by(user_id=user.id, source_id=source_id).one_or_none()
    if login is None or login.status != "active":
        from blixtbo.account_steps import for_login

        step = for_login(login)
        detail = f"Inget skickades. {step['title']}." if step.get("title") else f"Inget skickades. Du har inget konto kopplat hos {site.name} än."
        raise HTTPException(status_code=409, detail=detail.replace("….", "…").replace("..", "."))
    payload = build_apply_payload(listing_id, body)
    if (site.binding_apply or site.message_apply) and not payload.get("confirmed"):
        raise HTTPException(status_code=409, detail="Bekräfta i appen innan något skickas.")
    if not _application_allowed(db, user):
        raise HTTPException(status_code=402, detail="Premium krävs för att fortsätta.")
    db.add(Job(user_id=user.id, source_id=source_id, kind="apply", payload=json.dumps(payload, ensure_ascii=False)))
    db.commit()
    return {"queued": True, "listing_id": listing_id}


def _apply_job_listing(job: Job) -> str:
    try:
        return str(json.loads(job.payload or "{}").get("listing_id") or "")
    except ValueError:
        return ""


@app.post("/listings/{listing_id}/apply/cancel")
def cancel_apply(listing_id: str, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """GB-55 undo: take back an application that is still waiting in the queue. One that was sent is never touched."""
    jobs = db.query(Job).filter(Job.user_id == user.id, Job.kind == "apply").order_by(Job.run_at.desc()).limit(100).all()
    job = next((item for item in jobs if _apply_job_listing(item) == listing_id), None)
    if job is None:
        return {"cancelled": False, "state": "none", "listing_id": listing_id}
    if job.status == "queued":
        changed = (
            db.query(Job)
            .filter(Job.id == job.id, Job.status == "queued")
            .update({"status": "cancelled", "last_error": "cancelled_by_user"}, synchronize_session=False)
        )
        db.commit()
        if changed:
            return {"cancelled": True, "state": "cancelled", "listing_id": listing_id}
        db.refresh(job)
    state = {"cancelled": "cancelled", "done": "sent", "failed": "failed"}.get(job.status, "sending")
    return {"cancelled": job.status == "cancelled", "state": state, "listing_id": listing_id}


def application_state(job: Job) -> dict:
    """GB-62: what really happened to one swipe-yes. "sent" only when the landlord took it."""
    from blixtbo.outcomes import notice

    name = landlords.landlord_name(job.source_id)
    code = (job.last_error or "").strip()
    if job.status in ("queued", "running", None):
        state, title = "queued", f"Köad hos {name}"
    elif job.status == "done" and code in ("", "applied", "already_applied"):
        state, title = "sent", (f"Redan anmäld hos {name}" if code == "already_applied" else f"Skickad till {name}")
    elif job.status == "done":
        state, title = "not_sent", notice(code, name)[0]
    elif job.status in ("waiting_bankid",) or code == "needs_bankid":
        state, title = "waiting", f"Logga in hos {name} för att ansöka"
    elif job.status == "waiting_user":
        state = "waiting"
        title = {
            "needs_confirmation": f"Bekräfta ansökan till {name} i appen",
            "session_expired": f"Logga in hos {name} för att ansöka",
            "password_changed": f"Logga in hos {name} för att ansöka",
            "apply_manual": f"Ansök själv hos {name}",
        }.get(code, notice(code, name)[0])
    elif job.status == "cancelled":
        state, title = "cancelled", "Ångrad. Inget skickades."
    elif code == "apply_manual":
        state, title = "waiting", f"Ansök själv hos {name}"
    elif code in ("needs_bankid", "session_expired", "password_changed", "no_account"):
        state, title = "waiting", f"Logga in hos {name} för att ansöka"
    else:
        state, title = "not_sent", f"Skickades inte till {name}"
    return {
        "listing_id": _apply_job_listing(job),
        "source_id": job.source_id,
        "state": state,
        "title": title,
        "code": code if state != "sent" else "",
        "at": job.run_at.isoformat() if job.run_at else None,
    }


@app.get("/listings/applications")
def application_states(user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    """The newest state per listing for the signed-in user's swipe-yes applications."""
    jobs = db.query(Job).filter(Job.user_id == user.id, Job.kind == "apply").order_by(Job.run_at.desc()).limit(300).all()
    seen: dict[str, dict] = {}
    for job in jobs:
        item = application_state(job)
        if item["listing_id"] and item["listing_id"] not in seen:
            seen[item["listing_id"]] = item
    return {"applications": list(seen.values())}


def _totp_ok(user: User, code: str) -> bool:
    if not user.totp_secret:
        return False
    return pyotp.TOTP(user.totp_secret).verify(code, valid_window=1)


def _owner_candidate(request: Request, db: Session) -> User | None:
    user = user_from_firebase(request, db) if settings.data_backend == "firestore" else current_user(request, db)
    owner = (settings.owner_google_email or "").lower()
    if user is None or not owner or user.email.lower() != owner:
        return None
    return user


@app.put(settings.admin_path + "/landlords/{source_id}")
def admin_limit(source_id: str, body: dict, owner: User = Depends(require_owner), db: Session = Depends(get_db)) -> dict:
    from blixtbo.credentials import refuse_bankid_document
    from blixtbo.firebase_app import firestore_client

    if settings.data_backend != "firestore":
        raise HTTPException(status_code=409, detail="DATA_BACKEND är inte firestore.")
    document = {
        "applicationLimit": body.get("applicationLimit"),
        "plusLimit": body.get("plusLimit"),
        "plusPriceKr": body.get("plusPriceKr"),
        "plusUrl": str(body.get("plusUrl") or ""),
    }
    refuse_bankid_document(document)
    firestore_client().collection("config").document("landlords").collection("sources").document(source_id).set(document, merge=True)
    audit(db, owner.email, "admin.limits", source_id)
    return {"ok": True, "source_id": source_id}


@app.get(settings.admin_path)
def admin_home(request: Request, db: Session = Depends(get_db)) -> dict:
    user = _owner_candidate(request, db)
    if user is None:
        raise HTTPException(status_code=404)
    if not request.cookies.get("blixtbo_totp"):
        if not user.totp_secret:
            user.totp_secret = pyotp.random_base32()
            db.commit()
        return {"totp_required": True, "otpauth": pyotp.TOTP(user.totp_secret).provisioning_uri(user.email, issuer_name="Blixtbo")}
    users = db.query(User).count()
    logins = db.query(LandlordLogin).count()
    return {"users": users, "landlord_logins": logins}


@app.post(settings.admin_path + "/totp")
def admin_totp(body: dict, request: Request, db: Session = Depends(get_db)) -> JSONResponse:
    user = _owner_candidate(request, db)
    if user is None:
        raise HTTPException(status_code=404)
    if not _totp_ok(user, str(body.get("code") or "")):
        raise HTTPException(status_code=401, detail="Fel kod.")
    audit(db, user.email, "admin.totp")
    response = JSONResponse({"ok": True})
    response.set_cookie("blixtbo_totp", "yes", httponly=True, secure=True, samesite="strict", max_age=60 * 60 * 8)
    return response


@app.get(settings.admin_path + "/audit")
def admin_audit(owner: User = Depends(require_owner), db: Session = Depends(get_db)) -> list:
    rows = db.query(AuditLog).order_by(AuditLog.id.desc()).limit(100).all()
    return [{"actor": row.actor_email, "action": row.action, "target": row.target, "at": row.created_at.isoformat()} for row in rows]


@app.get(settings.admin_path + "/users")
def admin_users(owner: User = Depends(require_owner), db: Session = Depends(get_db)) -> list:
    audit(db, owner.email, "admin.users")
    rows = db.query(User).order_by(User.created_at.desc()).limit(200).all()
    return [{"id": row.id, "email": row.email, "name": row.name, "method": row.auth_method} for row in rows]


def _review_error(exc):
    from fastapi import HTTPException

    raise HTTPException(status_code=exc.status, detail=exc.detail)


@app.get("/reviews")
def reviews_mine(user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    from blixtbo.reviews import ReviewError, list_my_reviews

    try:
        return {"reviews": list_my_reviews(db, user)}
    except ReviewError as exc:
        _review_error(exc)


@app.post("/reviews")
def reviews_create(body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    from blixtbo.reviews import ReviewError, create_review

    try:
        return create_review(db, user, body)
    except ReviewError as exc:
        _review_error(exc)


@app.put("/reviews/{application_id}")
def reviews_update(application_id: str, body: dict, user: User = Depends(require_user), db: Session = Depends(get_db)) -> dict:
    from blixtbo.reviews import ReviewError, update_review

    try:
        return update_review(db, user, application_id, body)
    except ReviewError as exc:
        _review_error(exc)


@app.get(settings.admin_path + "/reviews.csv")
def reviews_admin_csv(rating: str | None = None, owner: User = Depends(require_owner), db: Session = Depends(get_db)) -> Response:
    from blixtbo.reviews import ReviewError, admin_reviews_csv

    try:
        body = admin_reviews_csv(db, rating)
    except ReviewError as exc:
        _review_error(exc)
    audit(db, owner.email, "admin.reviews.csv", rating or "")
    return Response(
        content=body,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="recensioner.csv"'},
    )


@app.get(settings.admin_path + "/reviews")
def reviews_admin(rating: str | None = None, owner: User = Depends(require_owner), db: Session = Depends(get_db)) -> dict:
    from blixtbo.reviews import ReviewError, admin_reviews

    try:
        payload = admin_reviews(db, rating)
    except ReviewError as exc:
        _review_error(exc)
    audit(db, owner.email, "admin.reviews", rating or "")
    return payload


from blixtbo.support import register as register_support

register_support(app, get_db, require_user)


from blixtbo import live_api  # noqa: E402  GB-57

live_api.register(app, require_user)


from blixtbo import bostadsbot  # noqa: E402  GB-59bot

bostadsbot.register(app, get_db, require_user)

from blixtbo import authmail  # noqa: E402  GB-58 smtp

authmail.register(app, get_db, require_user)

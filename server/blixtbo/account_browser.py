"""Create a landlord account in a real browser, the way a person does it on the landlord's own page.

Used only when the landlord's JSON signup meets a bot check. One persistent browser profile per user
and landlord (stable fingerprint: the same Chrome, locale, time zone and window every time), human
pacing, no stealth tricks and no captcha solving. If the page shows a captcha we stop and hand the
step to the user. Nothing here ever touches BankID.
"""

from __future__ import annotations

import hashlib
import json
import os
import random
from pathlib import Path

from blixtbo.steps import StepResult, finished, paused

ROOT = Path(os.environ.get("ACCOUNT_BROWSER_DIR", "/var/lib/blixtbo/browser"))
USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
CAPTCHA_FRAMES = ("recaptcha", "hcaptcha", "challenges.cloudflare.com", "turnstile", "captcha")

HOMEQ = {
    "url": "https://www.homeq.se/login",
    "open_signup": "text=Skapa ett nu",
    "email": "[data-testid=signupEmailInput]",
    "terms": "#terms-checkbox",
    "email_submit": "[role=dialog] button[type=submit], button[type=submit]:has-text('Fortsätt')",
    "password": "[data-testid=signupPasswordInput]",
    "confirm": "[data-testid=signupConfirmPasswordInput]",
    "submit": "#addPasswordButton",
    "code": "[data-testid=signupVerificationCodeInput]",
    "signup_api": "/api/v1/user/profile",
}


def profile_dir(source_id: str, profile_key: str) -> Path:
    digest = hashlib.sha256(f"{source_id}:{profile_key}".encode()).hexdigest()[:24]
    return ROOT / digest


def _pause(page, low: int = 180, high: int = 520) -> None:
    page.wait_for_timeout(random.randint(low, high))


def _type(page, selector: str, text: str) -> None:
    field = page.locator(selector).first
    field.click()
    _pause(page, 120, 300)
    field.press_sequentially(text, delay=random.randint(55, 130))
    _pause(page)


def _captcha_visible(page) -> bool:
    for frame in page.frames:
        url = (frame.url or "").lower()
        if any(marker in url for marker in CAPTCHA_FRAMES):
            return True
    body = page.locator("body").inner_text(timeout=2000).lower() if page.locator("body").count() else ""
    return "verify you are human" in body or "jag är inte en robot" in body or "i'm not a robot" in body


def handoff(name: str, url: str) -> StepResult:
    return paused(
        "captcha",
        f"{name} vill att du gör ett steg själv",
        f"{name} visade en robotkontroll. Blixtbo löser den inte. Öppna {name}, skapa kontot med samma e-post och lösenordet du valde, och tryck sedan på Jag har skapat kontot här.",
    )


def create(source_id: str, username: str, password: str, profile_key: str, secret: dict | None = None, *, stop_before_submit: bool = False) -> StepResult | None:
    if source_id != "homeq":
        return None
    sel = HOMEQ
    from playwright.sync_api import TimeoutError as PlaywrightTimeout
    from playwright.sync_api import sync_playwright

    folder = profile_dir(source_id, profile_key)
    folder.mkdir(parents=True, exist_ok=True)
    signup: dict = {}
    with sync_playwright() as playwright:
        context = playwright.chromium.launch_persistent_context(
            str(folder),
            headless=True,
            user_agent=USER_AGENT,
            locale="sv-SE",
            timezone_id="Europe/Stockholm",
            viewport={"width": 1280, "height": 800},
            args=["--disable-dev-shm-usage"],
        )
        try:
            # No consent pop-up (no tracking consent is given). In a dry check nothing but GET leaves the browser.
            def route(route, request):
                if "privacy-mgmt.com" in request.url:
                    return route.abort()
                if stop_before_submit and request.method not in ("GET", "HEAD", "OPTIONS"):
                    return route.abort()
                return route.continue_()

            context.route("**/*", route)
            page = context.pages[0] if context.pages else context.new_page()

            def on_response(response):
                if response.request.method == "POST" and response.url.split("?")[0].endswith(sel["signup_api"]):
                    try:
                        signup["status"] = response.status
                        signup["data"] = response.json()
                    except Exception:
                        signup["data"] = {}

            page.on("response", on_response)
            page.goto(sel["url"], wait_until="domcontentloaded", timeout=30000)
            page.wait_for_load_state("networkidle", timeout=15000)
            _pause(page, 600, 1200)
            if _captcha_visible(page):
                return handoff("HomeQ", sel["url"])
            page.locator(sel["open_signup"]).first.click()
            page.locator(sel["email"]).first.wait_for(state="visible", timeout=10000)
            _type(page, sel["email"], username)
            page.locator(sel["terms"]).first.click()
            _pause(page)
            page.locator(sel["email_submit"]).last.click()
            try:
                page.locator(sel["password"]).first.wait_for(state="visible", timeout=12000)
            except PlaywrightTimeout:
                if _captcha_visible(page):
                    return handoff("HomeQ", sel["url"])
                text = page.locator("[role=dialog]").first.inner_text(timeout=2000).lower() if page.locator("[role=dialog]").count() else ""
                if "redan" in text:
                    return paused("account_exists", "Du har redan ett konto hos HomeQ", f"HomeQ har redan ett konto med {username}. Logga in med ditt HomeQ-lösenord här.")
                return paused("site_changed", "HomeQ har ändrat registreringen", "Lösenordssteget visades inte. Kontot skapades inte.")
            _type(page, sel["password"], password)
            _type(page, sel["confirm"], password)
            if page.locator(sel["submit"]).count() == 0:
                return paused("site_changed", "HomeQ har ändrat registreringen", "Knappen för att skapa kontot saknas. Kontot skapades inte.")
            if stop_before_submit:
                return finished("Kontroll klar", "Alla fält hittades. Inget skickades.", "dry_checked")
            page.locator(sel["submit"]).first.click()
            try:
                page.locator(sel["code"]).first.wait_for(state="visible", timeout=20000)
            except PlaywrightTimeout:
                if _captcha_visible(page):
                    return handoff("HomeQ", sel["url"])
            status = int(signup.get("status") or 0)
            data = signup.get("data") if isinstance(signup.get("data"), dict) else {}
            if status == 0:
                return paused("site_changed", "HomeQ svarade inte", "Vi såg inget svar från HomeQ. Kontot kan saknas. Försök igen senare.")
            if status >= 400:
                error = str(data.get("error") or "")
                if error == "EmailInUse":
                    return paused("account_exists", "Du har redan ett konto hos HomeQ", f"HomeQ har redan ett konto med {username}. Logga in med ditt HomeQ-lösenord här.")
                if error == "RateLimited" or status == 429:
                    return paused("rate_limited", "HomeQ ber oss vänta", "HomeQ spärrar nya kontoförsök en stund. Försök igen om 20 minuter.")
                return paused("site_changed", "HomeQ har ändrat registreringen", f"HomeQ svarade {error or 'HTTP ' + str(status)}. Kontot skapades inte.")
            info = data.get("user_info") if isinstance(data.get("user_info"), dict) else {}
            if secret is not None:
                secret.update({"username": username, "password": password})
                if isinstance(info.get("token"), str) and info["token"]:
                    secret["token"] = info["token"]
            if not info.get("has_verified_email", False):
                return paused("needs_email", "Bekräfta e-posten från HomeQ", "Kontot hos HomeQ är skapat. Skriv in den sexsiffriga koden från mejlet från HomeQ.")
            if not info.get("has_kyc_verified", False):
                return paused("needs_identity", "Verifiera dig med BankID hos HomeQ", "Kontot hos HomeQ är skapat. Verifiera dig med BankID hos HomeQ. Blixtbo ser inte ditt BankID.")
            return finished("Konto skapat hos HomeQ", "Kontot hos HomeQ är skapat och kopplat.", "logged_in")
        finally:
            context.close()


if __name__ == "__main__":  # read-only selector check: python -m blixtbo.account_browser email
    import sys

    print(json.dumps(create("homeq", sys.argv[1], "Kontroll-" + os.urandom(6).hex() + "!A1", "selector-check", stop_before_submit=True).__dict__))

"""One honest answer to "what is the state of my account at this landlord, and what do I do now?".

The create flow, the job poll, GET /connections and the swipe-yes check all read this, so the
app never says "being created" in one place and "no account" in another.
"""

from blixtbo import landlords

WORKING = {"creating", "pending", "queued"}


def step_for(source_id: str, status: str | None, code: str | None, username: str = "") -> dict:
    site = landlords.landlord(source_id)
    name = site.name if site else source_id
    url = site.login_url if site else ""
    who = username or "din e-post"
    status = status or "none"
    code = code or ""
    base = {"source_id": source_id, "status": status, "code": code, "url": url}

    if status == "active":
        return {**base, "state": "connected", "action": "none", "title": f"{name} är kopplat", "body": f"Nästa ja hos {name} skickas med ditt konto där."}
    if status in WORKING:
        return {**base, "state": "working", "action": "wait", "title": f"Skapar kontot hos {name}…", "body": f"Blixtbo registrerar {who} på {name}s egen sida. Det tar oftast under en minut."}
    bankid_only = bool(site and site.requires_bankid and not site.accepts_password)
    if status == "needs_bankid" or code == "needs_bankid" or bankid_only:
        return {**base, "state": "needs_step", "action": "bankid", "title": f"BankID behövs hos {name}", "body": f"{name} kräver BankID. Du loggar in hos {name} själv, på din egen enhet. Blixtbo ser aldrig ditt BankID."}
    table = {
        "needs_email": ("code", f"Kontot hos {name} är skapat – bekräfta e-posten", f"{name} har mejlat en sexsiffrig kod till {who}. Skriv in den här, så bekräftar vi den hos {name}.", ""),
        "needs_identity": ("open", f"Verifiera dig med BankID hos {name}", f"Kontot hos {name} finns. {name} kräver att du verifierar dig med BankID innan du kan ansöka. Logga in hos {name} med {who} och lösenordet du valde, och verifiera dig där. Blixtbo ser aldrig ditt BankID.", f"Öppna {name}"),
        "account_exists": ("password", f"Du har redan ett konto hos {name}", f"{name} har redan ett konto med {who}. Skriv in ditt {name}-lösenord så kopplar vi det. Minns du det inte: tryck på Glömt lösenordet, välj ett nytt hos {name} och skriv in det här.", "Glömt lösenordet? Återställ hos " + name),
        "no_account": ("create", f"Det finns inget konto hos {name} med {who}", f"{name} känner inte till {who}. Skapa ett nytt konto med den e-posten, eller skriv e-posten du registrerade dig med.", ""),
        "password_changed": ("password", f"Lösenordet hos {name} stämmer inte", f"{name} godkände inte e-post och lösenord. Skriv in rätt lösenord, eller återställ det hos {name}.", "Glömt lösenordet? Återställ hos " + name),
        "session_expired": ("password", f"Logga in hos {name} igen", f"Inloggningen hos {name} har gått ut. Skriv in lösenordet en gång till.", "Glömt lösenordet? Återställ hos " + name),
        "captcha": ("open_then_password", f"{name} vill att du gör ett steg själv", f"{name} visade en robotkontroll. Blixtbo löser inte sådana. Skapa kontot hos {name} med {who}, och skriv sedan in lösenordet här så kopplar vi det.", f"Öppna {name}"),
        "needs_profile": ("open_then_password", f"Skapa kontot hos {name} själv", f"Blixtbo kan inte skapa konto hos {name}. Registrera dig där och skriv sedan in lösenordet här.", f"Öppna {name}"),
        "weak_password": ("create", f"{name} vill ha ett starkare lösenord", "Välj ett lösenord med minst 10 tecken, stor bokstav, siffra och tecken. Kontot är inte skapat än.", ""),
        "rate_limited": ("retry", f"{name} ber oss vänta", f"{name} spärrar nya försök en stund (ungefär 20 minuter). Inget är skapat eller skickat. Försök igen senare.", ""),
        "unreachable": ("retry", f"Vi når inte {name} just nu", f"{name} svarade inte. Inget är skapat. Försök igen om en stund.", ""),
        "site_changed": ("retry", f"{name} svarade oväntat", f"{name} svarade på ett sätt vi inte känner igen. Vi gissar inte, så inget mer skickades. Försök igen, eller koppla ett konto du redan har.", ""),
        "failed": ("retry", f"Det gick inte att skapa kontot hos {name}", "Något gick fel hos oss. Inget skickades. Försök igen.", ""),
    }
    action, title, body, label = table.get(code, ("retry", f"{name} behöver dig", f"Kopplingen till {name} är inte klar. Försök igen, eller koppla ett konto du redan har.", ""))
    return {**base, "state": "needs_step", "action": action, "title": title, "body": body, "label": label}


def for_login(login) -> dict:
    if login is None:
        return {"state": "none", "action": "create", "status": "none", "code": "", "title": "", "body": "", "url": ""}
    return step_for(login.source_id, login.status, login.last_error, login.username or "")

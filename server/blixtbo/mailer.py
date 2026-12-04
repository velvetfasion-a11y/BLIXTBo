"""Mail from support@blixtbo.se through Zoho SMTP (smtp.zoho.eu:465, SSL).

GB-58: every mail is multipart (plain text + simple Swedish HTML). Empty SMTP_*
variables switch mail off and nothing is sent. The password is read from the
environment only and never logged. Port 465 uses SSL; any other port uses STARTTLS.
"""

import html as _html
import logging
import os
import re
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parseaddr

log = logging.getLogger("blixtbo.mailer")

_disabled_logged = False

BRAND = "Blixtbo"
PINE = "#146048"
URL_RE = re.compile(r"(https?://[^\s<>\"]+)")


def smtp_configured() -> bool:
    return all(os.environ.get(name) for name in ("SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM"))


def reset_disabled_log() -> None:
    global _disabled_logged
    _disabled_logged = False


def _linkify(escaped: str) -> str:
    return URL_RE.sub(lambda m: f'<a href="{m.group(1)}" style="color:{PINE}">{m.group(1)}</a>', escaped)


def render_html(title: str, text: str, button: tuple[str, str] | None = None, footer: str = "") -> str:
    """Small table layout with inline styles (works in Gmail, Apple Mail and Outlook)."""
    paragraphs = []
    for block in text.strip().split("\n\n"):
        escaped = _html.escape(block.strip()).replace("\n", "<br>")
        paragraphs.append(f'<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:#1c1916">{_linkify(escaped)}</p>')
    button_html = ""
    if button:
        label, href = button
        button_html = (
            f'<p style="margin:24px 0"><a href="{_html.escape(href, quote=True)}" '
            f'style="display:inline-block;background:{PINE};color:#ffffff;text-decoration:none;'
            f'font-size:16px;font-weight:600;padding:14px 26px;border-radius:12px">{_html.escape(label)}</a></p>'
        )
    foot = _html.escape(footer).replace("\n", "<br>") if footer else ""
    return (
        '<!doctype html><html lang="sv"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{_html.escape(title)}</title></head>"
        '<body style="margin:0;padding:0;background:#f3f0ea;font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f0ea"><tr><td align="center" style="padding:32px 16px">'
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:20px">'
        '<tr><td style="padding:32px 28px">'
        f'<p style="margin:0 0 20px;font-size:20px;font-weight:700;color:{PINE}">{BRAND}</p>'
        f'<h1 style="margin:0 0 16px;font-size:22px;line-height:28px;color:#1c1916">{_html.escape(title)}</h1>'
        + "".join(paragraphs)
        + button_html
        + (f'<p style="margin:24px 0 0;font-size:13px;line-height:20px;color:#5c564e">{foot}</p>' if foot else "")
        + "</td></tr></table>"
        '<p style="margin:16px 0 0;font-size:12px;color:#5c564e">Blixtbo · support@blixtbo.se · blixtbo.se</p>'
        "</td></tr></table></body></html>"
    )


def send(to: str, subject: str, body: str, html: str | None = None) -> bool:
    """Send one message (text, plus HTML when given or generated from the text).

    Returns False when mail is off or the send fails. Never raises.
    """
    global _disabled_logged
    host = os.environ.get("SMTP_HOST") or ""
    port = os.environ.get("SMTP_PORT") or ""
    user = os.environ.get("SMTP_USER") or ""
    password = os.environ.get("SMTP_PASSWORD") or ""
    sender = os.environ.get("SMTP_FROM") or ""
    if not host or not port or not user or not password or not sender:
        if not _disabled_logged:
            log.info("mail_disabled")
            _disabled_logged = True
        return False
    to = (to or "").strip()
    if not to or "@" not in to or "\n" in to or "\r" in to:
        return False
    subject = " ".join((subject or "").split())[:200] or BRAND
    if html is None:
        html = render_html(subject, body)
    message = EmailMessage()
    message["From"] = sender
    message["To"] = to
    message["Subject"] = subject
    message["Date"] = formatdate(localtime=False)
    domain = (parseaddr(sender)[1].split("@")[-1] or "blixtbo.se").strip()
    message["Message-ID"] = make_msgid(domain=domain)
    message["Auto-Submitted"] = "auto-generated"
    message.set_content(body)
    message.add_alternative(html, subtype="html")
    try:
        if int(port) == 465:
            with smtplib.SMTP_SSL(host, 465, timeout=20) as smtp:
                smtp.login(user, password)
                smtp.send_message(message)
        else:
            with smtplib.SMTP(host, int(port), timeout=20) as smtp:
                smtp.starttls(context=ssl.create_default_context())
                smtp.login(user, password)
                smtp.send_message(message)
    except Exception:
        log.info("mail_failed")
        return False
    log.info("mail_sent")
    return True

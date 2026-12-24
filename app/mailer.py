"""Outbound email delivery for OTP verification (SMTP or Resend API).

Security rules:
- NEVER logs, prints, or returns the OTP code in responses or exceptions.
- Fails honestly with MailerNotConfigured when no provider is configured, so
  UI/tests never pretend an email was delivered.
"""
from __future__ import annotations

import smtplib
import ssl
from email.message import EmailMessage

import httpx

from . import config


class MailerNotConfigured(RuntimeError):
    """Raised when neither SMTP nor Resend email credentials are configured."""


class MailDeliveryError(RuntimeError):
    """Raised when the configured email provider rejects or fails delivery."""


def is_configured() -> bool:
    if config.RESEND_API_KEY and config.EMAIL_FROM:
        return True
    return bool(config.SMTP_HOST and config.EMAIL_FROM)


def provider_name() -> str:
    if config.RESEND_API_KEY and config.EMAIL_FROM:
        return "resend"
    if config.SMTP_HOST and config.EMAIL_FROM:
        return "smtp"
    return "none"


def send_otp_email(*, to_email: str, code: str, purpose: str, lang: str = "en") -> dict:
    """Deliver a 6-digit verification code via configured Resend or SMTP provider."""
    if not is_configured():
        raise MailerNotConfigured(
            "Email delivery is not configured on this server. Set RESEND_API_KEY or SMTP_HOST and EMAIL_FROM."
        )

    purpose_label = {
        "verify_email": "Verify your Samajh email",
        "admin_stepup": "Samajh Admin Verification Code",
        "login_otp": "Samajh Sign-in Code",
    }.get(purpose, "Samajh Verification Code")

    ttl_min = max(1, config.OTP_TTL_SECONDS // 60)
    body = (
        f"Your Samajh verification code is: {code}\n\n"
        f"This code expires in {ttl_min} minutes.\n"
        "Never share this code with anyone. Samajh staff will never ask for it.\n"
        "If you did not request this code, you can ignore this email.\n"
    )

    if config.RESEND_API_KEY and config.EMAIL_FROM:
        try:
            r = httpx.post(
                "https://api.resend.com/emails",
                headers={"Authorization": f"Bearer {config.RESEND_API_KEY}"},
                json={
                    "from": config.EMAIL_FROM,
                    "to": [to_email],
                    "subject": purpose_label,
                    "text": body,
                },
                timeout=12,
            )
            if r.status_code >= 300:
                raise MailDeliveryError(f"Email provider returned HTTP {r.status_code}.")
            return {"sent": True, "provider": "resend"}
        except httpx.HTTPError as exc:
            raise MailDeliveryError("Could not reach email provider.") from exc

    msg = EmailMessage()
    msg["From"] = config.EMAIL_FROM
    msg["To"] = to_email
    msg["Subject"] = purpose_label
    msg.set_content(body)
    try:
        if config.SMTP_PORT == 465:
            with smtplib.SMTP_SSL(config.SMTP_HOST, config.SMTP_PORT, context=ssl.create_default_context(), timeout=12) as srv:
                if config.SMTP_USER and config.SMTP_PASS:
                    srv.login(config.SMTP_USER, config.SMTP_PASS)
                srv.send_message(msg)
        else:
            with smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=12) as srv:
                srv.starttls(context=ssl.create_default_context())
                if config.SMTP_USER and config.SMTP_PASS:
                    srv.login(config.SMTP_USER, config.SMTP_PASS)
                srv.send_message(msg)
        return {"sent": True, "provider": "smtp"}
    except Exception as exc:  # noqa: BLE001
        raise MailDeliveryError("SMTP delivery failed. Check mail server settings.") from exc

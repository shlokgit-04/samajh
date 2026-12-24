"""CSPRNG email OTP generation, HMAC-SHA256 hashing, expiry, and attempt caps.

Security properties:
- Codes are never stored in plaintext (HMAC-SHA256 bound to email + purpose + HKDF key).
- Constant-time comparison prevents timing side-channels.
- Max 5 attempts per OTP, 60s resend cooldown, configurable TTL (default 10 min).
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
import time

from . import config, mailer, security, store

MAX_OTP_ATTEMPTS = 5
RESEND_COOLDOWN_SECONDS = 60


def _otp_hmac_key() -> bytes:
    return security.derive_key("samajh:email-otp:v1")


def hash_otp(email: str, purpose: str, code: str) -> str:
    msg = f"{email.lower().strip()}:{purpose}:{code.strip()}".encode("utf-8")
    return hmac.new(_otp_hmac_key(), msg, hashlib.sha256).hexdigest()


def generate_otp_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def issue_and_send_otp(*, user_id: int, email: str, purpose: str, lang: str = "en") -> dict:
    """Create a hashed OTP row and send via configured mailer. Never returns the code."""
    norm_email = email.lower().strip()
    now = int(time.time())
    latest = store.get_latest_otp(norm_email, purpose)
    if latest and now - int(latest["created_at"]) < RESEND_COOLDOWN_SECONDS:
        wait = RESEND_COOLDOWN_SECONDS - (now - int(latest["created_at"]))
        raise ValueError(f"Please wait {wait} seconds before requesting another code.")

    if not mailer.is_configured():
        raise mailer.MailerNotConfigured(
            "Email OTP delivery is not configured yet (set RESEND_API_KEY or SMTP_HOST and EMAIL_FROM)."
        )

    code = generate_otp_code()
    code_hash = hash_otp(norm_email, purpose, code)
    expires_at = now + config.OTP_TTL_SECONDS
    store.create_otp(
        user_id=user_id,
        email=norm_email,
        purpose=purpose,
        code_hash=code_hash,
        expires_at=expires_at,
        created_at=now,
    )
    res = mailer.send_otp_email(to_email=norm_email, code=code, purpose=purpose, lang=lang)
    return {"sent": True, "provider": res["provider"], "expires_in_seconds": config.OTP_TTL_SECONDS}


def verify_otp(*, email: str, purpose: str, code: str) -> tuple[bool, str, dict | None]:
    """Verify and consume an active OTP. Returns (ok, reason_key, otp_row)."""
    norm_email = email.lower().strip()
    cleaned = "".join(ch for ch in str(code or "") if ch.isdigit())
    if len(cleaned) != 6:
        return False, "invalid_format", None

    row = store.get_latest_otp(norm_email, purpose)
    if not row:
        return False, "not_found", None
    if row.get("used_at"):
        return False, "already_used", None
    if int(time.time()) > int(row["expires_at"]):
        return False, "expired", None
    if int(row.get("attempts") or 0) >= MAX_OTP_ATTEMPTS:
        return False, "too_many_attempts", None

    expected = row["code_hash"]
    supplied = hash_otp(norm_email, purpose, cleaned)
    if not hmac.compare_digest(expected, supplied):
        store.increment_otp_attempts(row["id"])
        return False, "wrong_code", None

    store.mark_otp_used(row["id"])
    return True, "ok", row

# Samajh — Authentication, Email OTP & Signing Setup Guide

Because `github.com/shlokgit-04/samajh` is a **public repository**, never commit real credentials, emails, OAuth secrets, SMTP passwords, or signing keystores. Configure them strictly as **server environment variables** or **GitHub Actions Repository Secrets**.

## 1. Trusted Administrators (Server-Only Env Var)
Set `ADMIN_EMAILS` to a comma-separated list of your four trusted administrator email addresses:
```text
ADMIN_EMAILS=admin1@example.com,admin2@example.com,admin3@example.com,admin4@example.com
```
**Enforcement in `app/routes_auth.py`:**
1. Email must be verified (`email_verified == 1` via Google OAuth OR email OTP).
2. Verified email must match `ADMIN_EMAILS`.
3. User must pass a fresh **Admin Step-Up Email OTP** (`/api/auth/admin/otp/send` + `/verify`).
4. API keys added in the Admin Console remain **masked, write-only, and private (`shared_enabled=0`)** until explicitly shared.

## 2. Google OAuth 2.0 / OpenID Connect
1. Open Google Cloud Console → **APIs & Services → Credentials → Create Credentials → OAuth client ID (Web application)**.
2. Add **Authorized redirect URI**: `https://<your-domain>/api/auth/google/callback` (for local dev: `http://127.0.0.1:8000/api/auth/google/callback`).
3. Set environment variables:
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `GOOGLE_REDIRECT_URI` (optional override)

## 3. Real Email OTP Delivery (Choose One)
- **Resend (recommended, free tier available):**
  - `RESEND_API_KEY=<key>`
  - `EMAIL_FROM=Samajh <no-reply@your-verified-domain>`
- **SMTP (e.g. Brevo / Gmail App Password / Postmark):**
  - `SMTP_HOST`, `SMTP_PORT` (`587` STARTTLS or `465` SSL), `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`

## 4. Android Release Signing (GitHub Actions Secrets)
Without these secrets, CI produces an **unsigned/debug verification APK** (explicitly labeled non-Play-Store). To produce signed APK + Play-ready AAB:
- `ANDROID_KEYSTORE_BASE64` — base64 of your `.jks` upload keystore
- `ANDROID_KEYSTORE_PASSWORD`
- `ANDROID_KEY_ALIAS`
- `ANDROID_KEY_PASSWORD`

*Never instruct users to disable Google Play Protect. Always publish `SHA256SUMS.txt` alongside GitHub Release assets.*

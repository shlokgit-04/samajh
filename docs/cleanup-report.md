# Samajh — Codebase Cleanup & Refactoring Report (Phase 8)

## Removed / Fixed Items
| Category | Item | Reason |
|---|---|---|
| **Unsafe Auth Shortcut** | Unverified `email in config.ADMIN_EMAILS` check in `app/routes_auth.py` | Previously granted Admin privileges without email verification or secondary OTP. Replaced with 3-factor Admin gate (verified email + `ADMIN_EMAILS` allowlist + fresh Admin Step-Up Email OTP). |
| **Auto-Shared API Keys** | Unconditional loading of all `ai_keys` DB rows in `app/ai_router.py` | Added explicit `shared_enabled` opt-in column (default `0`), keeping newly added keys masked, write-only, and unshared until explicitly enabled by an admin. |
| **Duplicate Boot Request** | Duplicate `GET /api/auth/me` call on startup in `static/app.js` + `static/autofill.js` | Removed via shared `window.__samajhMePromise` (Phase 9). |
| **Unbounded Re-renders** | Full chat `innerHTML` rebuild on every SSE delta chunk in `static/sarthi.js` | Replaced with `patchStreamingMessage()` delta updater (Phase 9). |
| **Slow Dynamic Regexes** | Per-field `_norm()` + `re.search()` inside `app/form_matcher.py` loop | Pre-compiled once at import time (`4.1×` faster). |
| **Redundant DOM Scans** | `scroll()` and unchanged `switch_tab()` running 150-node `getComputedStyle` walk | Replaced with `_FAST_SIG_JS` signature check and `skip_inspect=True` on scroll. |
| **Unused SQLite Write Locks** | `list_profiles`/`get_profile` using write transaction `_tx()` | Switched to read lock `_lock` + composite indexes removing all `TEMP B-TREE` sorts. |
| **Preserved Deliberately** | Legacy Fernet Vault (`app/routes_scans.py`, `app/routes_vault.py`), `static/portal/*`, `static/test-portal.*`, backup branches (`backup-original`, `backup-pre-zk-vault`) | Still referenced by existing user records, E2E tests, Diagnostics demo link, and Git safety rules. |

## Centralised Modules Added
- `app/mailer.py` — single SMTP / Resend email OTP transport (no OTP logging).
- `app/otp_service.py` — single CSPRNG HMAC-SHA256 OTP generator/verifier with expiry & attempt limits.
- `app/oauth_google.py` — single Google OIDC/PKCE + JWKS RS256 ID token verifier.
- `app/routes_system.py` — centralised app version, verified GitHub Releases update checker, and safe diagnostics.
- `static/i18n.js` — centralised EN / HI / MR full-app dictionary & locale formatter registry.
- `static/voice.js` — optional, disclosure-gated Web Speech TTS/STT & safe voice commands (never auto-approves sensitive actions).
- `static/diagnostics.js` — citizen-simple + advanced diagnostics UI & redacted report export.
- `static/updates.js` — stable/beta update discovery, release notes, postpone, and active-task guard.
- `pyproject.toml` — centralised `ruff` lint & `pytest` configuration.

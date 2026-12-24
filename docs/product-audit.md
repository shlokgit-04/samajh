# Samajh — Complete Repository Audit & Classification (Phase 1)

**Audited:** `2026-12-24` on branch `master` (`1097715`, clean working tree)  
**GitHub remote:** `https://github.com/shlokgit-04/samajh` (`PUBLIC`, default branch: `master`, 0 releases, 0 workflows prior to this phase)  
**Backup branches preserved:** `backup-original` (`f164907`), `backup-pre-zk-vault` (`37798f2`)

## Feature & Component Inventory

| Component | Path(s) | Classification | Notes / Action |
|---|---|---|---|
| App factory, CSP, GZip (SSE-safe) | `app/main.py` | **Required & working** | Add `routes_system`, update CSP for optional Google OAuth redirects |
| Configuration & env vars | `app/config.py`, `.env.example` | **Required but incomplete** | Add Google OAuth, SMTP/Resend, OTP TTL, `APP_VERSION`, `UPDATE_REPO`, `ADMIN_OTP_TTL_SECONDS` |
| SQLite store & WAL tuning | `app/store.py` | **Required & working** | Extend additively with `email_otps`, `oauth_states`, `users.email_verified`, `users.google_sub`, `users.admin_verified_until`, `ai_keys.shared_enabled` |
| Auth & Admin gate | `app/routes_auth.py` | **Unsafe (fixed in this phase)** | Previously granted Admin on unverified `email in ADMIN_EMAILS`. Upgrading to Google OAuth + Email OTP + mandatory Admin Step-Up OTP |
| Admin AI Key Vault | `app/routes_admin.py`, `app/ai_router.py`, `static/admin.js` | **Required but incomplete** | Keep keys write-only & masked; add explicit `shared_enabled` opt-in (default `0`) so keys do not auto-expose |
| Password/JWT/Fernet crypto | `app/security.py` | **Required & working** | Keep unchanged; add CSPRNG OTP HMAC helper in `app/otp_service.py` |
| Isolated multi-tab Playwright browser | `app/browser_service.py`, `app/ssrf_proxy.py`, `app/url_guard.py` | **Required & working** | Preserve ZK boundary (`zk_document`/`zk-vault` absent). Desktop-only; Android uses restricted native WebView bridge |
| Form matching engine | `app/form_matcher.py` | **Required & working** | Pre-compiled regex matcher (4.1× faster); reused by backend & diagnostics |
| Agent permission & executor | `app/agent_permissions.py`, `app/sarthi_executor.py`, `app/sarthi_agent.py` | **Required & working** | Preserve deterministic permission gate & `<untrusted_data>` fencing |
| Sarthi API & SSE routes | `app/routes_sarthi.py` | **Required & working** | Keep intact; add system diagnostics & update API separately |
| Zero-Knowledge Vault & Gateway | `app/routes_zk_vault.py`, `static/vault_crypto.js`, `static/vault_extract.js`, `static/vault_zk.js`, `extension/` | **Required & working** | Zero-knowledge invariant preserved (`zk-aes256gcm-v2`, 600k PBKDF2, single-use origin-pinned grants) |
| Legacy server-encrypted scans | `app/routes_scans.py`, `app/routes_vault.py` | **Deprecated / preserved** | Clearly labeled **not zero-knowledge**; kept for backward compatibility |
| Dashboard / Tracker / Alerts | `app/routes_tracker.py`, `static/app.js` | **Required & working** | Simplify copy & wire full EN/HI/MR i18n |
| Explore / Schemes / Centres / PDFs | `app/routes_reco.py`, `app/routes_pdf.py`, `app/pdf.py`, `data/*.json` | **Required & working** | Wire EN/HI/MR labels and verified badges |
| Document reader & PII redactor | `app/routes_docs.py`, `app/doc_intel.py`, `app/redact.py`, `app/gemini_client.py` | **Required & working** | Preserve explicit AI consent & PII masking |
| E2EE Autofill profile | `app/routes_autofill.py`, `static/autofill.js` | **Required & working** | Boot `/api/auth/me` already deduplicated |
| Sarthi UI + Beginner copy | `static/sarthi.js`, `static/sarthi.css`, `static/sarthi_copy.js`, `static/sarthi_bridge.js` | **Required but incomplete** | Complete EN/HI/MR coverage across entire app via centralized `static/i18n.js` |
| Service Worker & PWA manifest | `static/sw.js`, `static/manifest.webmanifest` | **Required & working** | Bump cache to `samajh-shell-v8` with new modules |
| Synthetic portals & demos | `static/portal/*`, `static/test-portal.*` | **Required (testing/demo)** | Linked from Built-in Diagnostics ("Open synthetic scholarship demo") |
| Static info pages | `static/about.html`, `static/privacy.html` | **Required & working** | Add `static/download.html` platform-aware release page |
| Seed / Smoke scripts | `scripts/seed_forms.py`, `scripts/smoke_test.py` | **Required (ops/dev)** | Keep; verify clean |
| Automated tests | `tests/*.py`, `tests/zk_crypto_and_perf.mjs` | **Required & working** | 119 Python + ZK Node suite; extend with OAuth/OTP/admin/system/i18n tests |
| Desktop packaging | *(missing)* | **Required (new)** | Add `desktop/` (Electron + PyInstaller + `electron-updater` + icons) |
| Android & iOS packaging | *(missing)* | **Required (new)** | Add `mobile/` (Capacitor + restricted Android `SarthiBridgePlugin` + iOS prep) |
| CI/CD & Auto-update workflows | *(missing)* | **Required (new)** | Add `.github/workflows/{ci,release-desktop,release-android,release-ios}.yml` |
| Deployment config | `Dockerfile`, `render.yaml`, `supabase/schema.sql` | **Required & working** | Keep `BROWSER_ENABLED=0` on 512 MB Render free tier |
| Local dev key & DB | `data/samajh.db`, `data/.secret.key` | **Local secret (gitignored)** | Never commit; excluded via `.gitignore` |

## Toolchain Audit (Local Windows Host)
- **Available locally:** Python `3.13.9`, Node.js, `npm`/`npx`, `gh` CLI (authenticated as `shlokgit-04` with `repo` & `workflow` scopes).
- **Not installed locally:** JDK / Android SDK / Gradle / `adb`, Rust / Cargo, PyInstaller, NSIS / Inno Setup, Docker, `ruff`, `mypy`, `bandit`, `pip-audit`.
- **Implication:** Real Windows `.exe`, Linux `AppImage`/`.deb`, and Android APK/AAB binaries are compiled via **GitHub Actions** hosted runners (`windows-latest`, `ubuntu-latest`), gated strictly on CI test success. Local verification runs full `pytest`, Node checks, and Playwright Chromium UI/responsive/i18n tests.
- **Credentials not configured locally:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SMTP_HOST`, `RESEND_API_KEY`, `ADMIN_EMAILS`, Android keystore secrets, Apple Developer signing certificates. Exact setup instructions live in `docs/auth-setup.md` and `docs/ios-readiness.md`.

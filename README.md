# Samajh (समझ)

Independent citizen assistance platform focused on **Regulation, Governance and Process Reform**. Samajh helps Indian citizens understand notices and rules, discover schemes/forms/official portals, organize encrypted documents in **Vault**, and navigate official workflows with **Sarthi**.

> **Disclaimer:** Samajh is **not** an official government portal and never represents any government department. Always verify fees, deadlines, eligibility, and final submissions on official `.gov.in` / `.nic.in` websites.

---

## Application Structure (4 Primary Sections)

1. **Dashboard** — KPI summary (tracked applications, deadlines/alerts, Vault documents, expiring soon), full application lifecycle tracker with timeline events, alerts strip, recent Sarthi activity, document readiness summary, and role-based scheme recommendations.
2. **Explore** — Unified searchable directory of government schemes, forms/services, official opportunity portals (NSP, NCS, AICTE Internship, myScheme, SWAYAM), checklist PDF downloads, and office/centre search with Maps links. Unverified entries are explicitly labeled `Verify on official portal`.
3. **Sarthi** — Beginner-first **agentic multi-tab browser workspace** defaulting to **Simple Mode** (plain language, 5-step onboarding, Start Page with verified official portal links, grouped form approval sections, EN/HI/MR starter copy, and collapsible mobile dock at `360–430 px`) with a **Settings toggle for Advanced Mode** (full 4-column table, session IDs, manual takeover, MV3 envelope copy, raw activity log, and live latency metrics). Powered by isolated per-user Playwright Chromium behind a socket-level DNS-rebinding SSRF proxy (`app/ssrf_proxy.py`), pre-compiled multi-signal form matcher (`app/form_matcher.py`), deterministic permission engine (`app/agent_permissions.py`), SSE execution timeline with instant Stop (`app/sarthi_executor.py`), and streaming-safe GZip compression. See [`docs/sarthi-architecture.md`](docs/sarthi-architecture.md).
4. **Vault** — Encrypted storage for PDF, JPG, PNG, and WebP (magic-byte validated, decompression-bomb protected), categories, search & expiry filters, authenticated preview & download, editable extracted metadata, user-controlled retention, audit log, **Smart Document Matcher**, and **End-to-End Encrypted Auto-fill Profile** (AES-256-GCM / PBKDF2-SHA256 in the browser).

- **Admin API-Key Console** (strictly gated behind **3-factor authorization**: verified email + `ADMIN_EMAILS` server env var + fresh 6-digit Admin Step-Up Email OTP; newly added keys are encrypted, masked, write-only, and **private/unshared by default** until explicitly shared)
- **Built-in System Health, Diagnostics & Update Discovery** (`static/diagnostics.js`, `static/updates.js`, `/api/system/*`) with redacted JSON report export and active-task update pausing.

Profile, privacy settings, diagnostics, updates, data export, account deletion, and the **Admin API-Key Console** live behind the header Profile icon.

---

## Multi-Platform Apps & Downloads (`v2.0.0`)

- **Download Page:** Open [`/download.html`](static/download.html) to auto-detect your device and download verified builds directly from official GitHub Releases with `SHA256SUMS.txt` integrity verification.
- **Windows x64 & Linux Desktop (`desktop/`):** Electron + PyInstaller standalone apps with `electron-updater` (pauses during active Sarthi tasks, lets users postpone, never overwrites user data).
- **Android (`mobile/`):** Capacitor (`com.samajh.app`, `Samajh`) with a restricted HTTPS-only native bridge (`SarthiBridgePlugin.java` — never exposes Vault keys or arbitrary Android APIs). CI builds signed APK + AAB when `ANDROID_KEYSTORE_*` secrets are configured, or clearly labeled CI debug-verification APKs otherwise.
- **iOS (`mobile/`, `docs/ios-readiness.md`):** Configuration and WKWebView readiness workflow prepared; signed IPA/TestFlight requires an Apple Developer account and signing certificates.

---

## Documentation Index

- [`docs/product-audit.md`](docs/product-audit.md) — Full feature & component inventory
- [`docs/cleanup-report.md`](docs/cleanup-report.md) — Codebase cleanup & centralization report
- [`docs/auth-setup.md`](docs/auth-setup.md) — Google OAuth, Resend/SMTP OTP, `ADMIN_EMAILS`, and Android signing setup
- [`docs/ios-readiness.md`](docs/ios-readiness.md) — Honest iOS WKWebView & Apple signing status
- [`docs/sarthi-architecture.md`](docs/sarthi-architecture.md) — Agentic multi-tab browser & security architecture

---

## Encryption Honesty

| Data | Encryption Model | Server Access |
|---|---|---|
| **Zero-Knowledge Vault (`zk_*` tables)** | Client-side WebCrypto `AES-256-GCM` (`zk-aes256gcm-v2`), random 256-bit `VMK` wrapped by `PBKDF2-SHA256` (600,000 rounds) + HKDF 256-bit Recovery Key, unique random 256-bit `DEK` per doc, AAD-bound | **Zero-Knowledge ciphertext only** — server & admins cannot decrypt files, metadata, or extracted fields |
| **Auto-fill profile** | Client-side WebCrypto AES-256-GCM (PBKDF2-SHA256, 250,000 rounds) | **E2EE** — passphrase never leaves browser; server stores opaque ciphertext only |
| **Legacy Scans & Sarthi chats** | Per-user HKDF-SHA256 → Fernet (server-side encryption at rest in SQLite BLOBs) | **NOT Zero-Knowledge** — server decrypts on demand for preview, matching, and consented AI reading |
| **Admin AI API keys** | Dedicated HKDF-SHA256 → Fernet key (`samajh:admin:apikeys:v1`) | Encrypted at rest; never logged or returned unmasked |

> **Zero-Knowledge Trust Boundaries:**
> 1. The hosting server delivers the app's static HTML/JS; a compromised host serving malicious JS could intercept future browser unlocks.
> 2. Local extraction supports selectable-text PDFs (native `DecompressionStream`); scanned PDFs/images require optional local OCR or manual entry (never silently sent to the server or AI).
> 3. **No admin backdoor:** losing both your Vault passphrase and one-time Recovery Key makes Zero-Knowledge documents permanently unrecoverable.
> 4. Remote Playwright (`app/browser_service.py`) is intentionally excluded from Zero-Knowledge autofill because a remote server cannot be zero-knowledge.

## Zero-Knowledge MV3 Browser Extension (`extension/`)

1. Open Chrome, Edge, or Brave and go to `chrome://extensions` (or `edge://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and choose the `extension/` directory.
4. In Samajh **Vault → Vault Access Gateway & Autofill Bridge**, issue a single-use, origin-pinned Transfer Envelope (~1.2 KB ciphertext-only) for the target site (try `/test-portal.html` locally).
5. Open the target website, click the **Samajh ZK Bridge** extension icon, paste the envelope, enter your Vault passphrase (held in popup RAM only), review the masked matched/blocked/unmatched fields, and click **Approve & Fill**. The extension never fills passwords/OTP/CAPTCHA/cards and never auto-submits.

## Measured ZK Performance Benchmarks (Node v24.14.0 Web Crypto, synthetic payloads)

| Operation | Measured Time / Size |
|---|---|
| Keyring setup (`PBKDF2-SHA256` 600k + wraps) | `521.99 ms` |
| Keyring unlock (`PBKDF2-SHA256` 600k + verify) | `471.88 ms` |
| Local `FlateDecode` PDF extract + schema parse | `39.64 ms` |
| Extension Transfer Envelope size | **`1,259 bytes` (`1.23 KB`)** (no file blob) |
| Extension envelope decrypt (incl. 600k PBKDF2) | `358.82 ms` |
| Deterministic DOM field match (10 inputs, 5 blocked) | `2.29 ms` |
| 1 MB doc — encrypt / fields-only decrypt / full-file decrypt | `85.03 ms` / **`5.31 ms`** / `47.73 ms` |
| 5 MB doc — encrypt / fields-only decrypt / full-file decrypt | `419.55 ms` / **`2.94 ms`** / `34.77 ms` |

*Benchmarks run on this Windows development machine with synthetic payloads (`node tests/zk_crypto_and_perf.mjs`); mobile devices will be slower for 600k PBKDF2 iterations.*

---

## Local Setup

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate  |  Linux/macOS: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app --reload --port 8000
```

Optional local Playwright browser automation (requires extra disk/RAM):
```bash
pip install playwright
playwright install chromium
```

Run tests:
```bash
python -m pytest tests/ -v
node tests/zk_crypto_and_perf.mjs
```

---

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `ENV` | `development` | Set `production` on live HTTPS hosts (enforces `APP_SECRET_KEY >= 24 chars` & `Secure` cookies) |
| `APP_SECRET_KEY` | dev file `.secret.key` | Master secret for JWT signing, per-user Vault keys, and Admin API-key encryption (**mandatory in production**) |
| `ACCESS_TOKEN_DAYS` | `7` | Session cookie lifetime (days) |
| `COOKIE_SECURE` | `0` | Set `1` behind HTTPS |
| `TRUST_PROXY_HEADERS` | `0` | Set `1` only behind a trusted reverse proxy (e.g., Render/Nginx) |
| `ALLOWED_ORIGINS` | `""` | Optional comma-separated extra trusted origins for CSRF checks |
| `ADMIN_BOOTSTRAP_TOKEN` | `""` | Optional one-time secret for `POST /api/auth/admin-bootstrap` (recommended over unverified `ADMIN_EMAILS`) |
| `ADMIN_EMAILS` | `""` | Comma-separated authorised admin emails (server-side only; requires verified email + fresh Admin Step-Up Email OTP) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | `""` | Optional Google OAuth 2.0 / OIDC login (PKCE S256 + `state` + `nonce` + RS256 JWKS verification) |
| `RESEND_API_KEY` / `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `EMAIL_FROM` | `""` | Optional email delivery provider for Email Verification OTP, Login OTP, and Admin Step-Up OTP |
| `OTP_TTL_SECONDS` / `ADMIN_OTP_TTL_SECONDS` | `600` / `3600` | Email OTP validity and Admin step-up session duration |
| `SAMAJH_VERSION` / `SAMAJH_UPDATE_REPO` / `SAMAJH_UPDATE_CHANNEL` | `2.0.0` / `shlokgit-04/samajh` / `stable` | Release version, GitHub Releases repository, and update channel (`stable` or `beta`) |
| `GEMINI_API_KEYS` | `""` | Optional comma-separated Gemini API keys (env fallback alongside Admin UI keys) |
| `OPENROUTER_API_KEYS` | `""` | Optional comma-separated OpenRouter keys |
| `GEMMA_MODEL` | `gemma-4-31b-it` | Default Gemini/Gemma primary model |
| `GEMMA_FALLBACK_MODEL` | `gemma-4-26b-a4b-it` | Default Gemini/Gemma fallback model |
| `BROWSER_ENABLED` | `1` | Set `0` on low-RAM hosts without Chromium |
| `SCAN_RETENTION_DAYS` | `30` | Default auto-delete retention period for Vault docs |
| `MAX_SCANS_PER_USER` | `100` | Per-user Vault document cap |
| `SAMAJH_DB_PATH` | `data/samajh.db` | SQLite database file path (point to a persistent volume in production) |
| `SUPABASE_URL` / `SUPABASE_SERVICE_KEY` | `""` | Optional Supabase backend for shared `forms` and anonymous `usage_log` |

---

## Admin API-Key Configuration

1. Do **not** commit API keys to Git or paste them in frontend code/localStorage.
2. Promote your account to Admin securely using either:
   - `POST /api/auth/admin-bootstrap` with `{"token": "<ADMIN_BOOTSTRAP_TOKEN>"}` while signed in, **or**
   - Setting `ADMIN_EMAILS` on the server after registering your account.
3. Click your name/profile icon → **Open Admin API-Key Console**.
4. Add Gemini/Gemma or OpenRouter API keys (encrypted at rest, displayed masked as `••••xxxx` only), test live connectivity, configure preferred/fallback models, monitor sanitized errors, and inspect the audit log.

---

## Deployment & Persistence

### Docker (Recommended)
```bash
# Lean build (free-tier / 512 MB RAM hosts)
docker build -t samajh .
# Full build with headless Playwright Chromium (1 GB+ RAM recommended)
docker build --build-arg INSTALL_PLAYWRIGHT=1 -t samajh .
```

### Render Free Tier Blueprint
`render.yaml` is included for one-click deployment on Render's $0 free Docker web service (`ENV=production`, `COOKIE_SECURE=1`, `BROWSER_ENABLED=0`, auto-generated `APP_SECRET_KEY` and `ADMIN_BOOTSTRAP_TOKEN`, health check `/api/health`). Note that Render's free tier has an ephemeral disk across restarts/redeploys — attach a persistent disk or migrate user tables to PostgreSQL for durable production data.

### Backup & Recovery
- Back up **both** the SQLite database file (`SAMAJH_DB_PATH`, using `sqlite3 samajh.db ".backup backup.db"`) **and** `APP_SECRET_KEY` separately in encrypted secret storage.
- Without the original `APP_SECRET_KEY`, encrypted Vault documents, Sarthi histories, and stored API keys cannot be decrypted.
- Encrypt backup archives at rest (`gpg -c` or `age`) before uploading to off-site storage.

---

## PWA Installation

Samajh ships with `manifest.webmanifest`, PNG/SVG icons, and `sw.js` (caches public static shell assets only — strictly bypasses `/api/*` and authenticated responses):
- **Android / Chrome:** Open the HTTPS URL → menu → **Install app** / **Add to Home screen**.
- **iOS / Safari:** Open the HTTPS URL → **Share** → **Add to Home Screen**.
- **Desktop Chrome / Edge:** Click the install icon in the address bar.

---

## Known Limitations

- All `data/forms.json` and `data/schemes.json` entries carry `needs_verification: true` and `data/centres.json` is sample data; verify details on official portals before relying on them.
- Jobs/internships/admissions link to official directories (`ncs.gov.in`, `internship.aicte-india.org`, `scholarships.gov.in`, `swayam.gov.in`) rather than scraping unverified listings.
- On 512 MB free-tier hosts without Chromium (`INSTALL_PLAYWRIGHT=0`), the Sarthi Browser panel honestly reports unavailability and opens official links safely in a new tab.
- Built-in rate limiting is in-memory per process; use a shared store (e.g., Redis) if scaling horizontally.
- No native Android APK was compiled in this environment (Android SDK/Gradle/Bubblewrap toolchain not installed); the installable PWA is provided instead.

# Samajh (समझ)

Independent citizen assistance platform focused on **Regulation, Governance and Process Reform**. Samajh helps Indian citizens understand notices and rules, discover schemes/forms/official portals, organize encrypted documents in **Vault**, and navigate official workflows with **Sarthi**.

> **Disclaimer:** Samajh is **not** an official government portal and never represents any government department. Always verify fees, deadlines, eligibility, and final submissions on official `.gov.in` / `.nic.in` websites.

---

## Application Structure (4 Primary Sections)

1. **Dashboard** — KPI summary (tracked applications, deadlines/alerts, Vault documents, expiring soon), full application lifecycle tracker with timeline events, alerts strip, recent Sarthi activity, document readiness summary, and role-based scheme recommendations.
2. **Explore** — Unified searchable directory of government schemes, forms/services, official opportunity portals (NSP, NCS, AICTE Internship, myScheme, SWAYAM), checklist PDF downloads, and office/centre search with Maps links. Unverified entries are explicitly labeled `Verify on official portal`.
3. **Sarthi** — Persistent encrypted conversation history (create/rename/delete), SSE streaming responses with stop/retry/copy/TTS, safe Markdown, local-first PDF/image attachment scanning, consent toggles for profile/Vault matching, prompt-injection delimiters, structured Document Reader, and an **integrated Playwright browser panel** (resizable desktop split-pane, mobile tabbed layout) with SSRF/DNS-rebinding guards, download blocking, ephemeral approved Vault uploads, and human-approval pause gates for CAPTCHA/OTP/password/payment/final-submit.
4. **Vault** — Encrypted storage for PDF, JPG, PNG, and WebP (magic-byte validated, decompression-bomb protected), categories, search & expiry filters, authenticated preview & download, editable extracted metadata, user-controlled retention, audit log, **Smart Document Matcher**, and **End-to-End Encrypted Auto-fill Profile** (AES-256-GCM / PBKDF2-SHA256 in the browser).

Profile, privacy settings, data export, account deletion, and the **Admin API-Key Console** (visible only to admins) live behind the header Profile icon.

---

## Encryption Honesty

| Data | Encryption Model | Server Access |
|---|---|---|
| **Vault documents, metadata, extracted text & Sarthi chats** | Per-user HKDF-SHA256 → Fernet (server-side encryption at rest in SQLite BLOBs) | **NOT E2EE** — server decrypts on demand for preview, matching, and consented AI reading |
| **Auto-fill profile** | Client-side WebCrypto AES-256-GCM (PBKDF2-SHA256, 250,000 rounds) | **E2EE** — passphrase never leaves browser; server stores opaque ciphertext only |
| **Admin AI API keys** | Dedicated HKDF-SHA256 → Fernet key (`samajh:admin:apikeys:v1`) | Encrypted at rest; never logged or returned unmasked |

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
| `ADMIN_EMAILS` | `""` | Optional comma-separated admin emails (use carefully — prefer bootstrap token) |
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

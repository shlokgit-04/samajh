# Sarthi Agentic Browser Workspace — Architecture & Security Model

## Execution Flow

```text
User Instruction (natural language)
        │
        ▼
POST /api/sarthi/agent/tasks/stream (SSE)
        │
        ├─► UNDERSTAND  (mask PII, scan prompt injection, classify goal)
        ├─► PLAN        (build controlled permission-gated step sequence)
        ├─► INSPECT     (active tab DOM + context via Playwright BrowserManager)
        ├─► COMPARE     (optional read-only inspection of reference tab(s))
        ├─► IDENTIFY    (multi-signal form_matcher.py + catalogue schema hints)
        ├─► REQUEST     (separate Zero-Knowledge Vault Bridge consent prompt)
        ├─► APPROVE     (Field-Level Preview: Profile / Vault / Edit / Skip)
        ├─► EXECUTE     (POST /execute-fills -> PermissionEngine -> fill_batch)
        ├─► VERIFY      (live DOM readback check, values redacted from logs)
        └─► REPORT      (grounded summary; optional AI explain if consented)
```

## Module Map

| Module | Responsibility |
|---|---|
| `app/ssrf_proxy.py` | Stdlib loopback HTTP/HTTPS `CONNECT` forward proxy (`127.0.0.1:0`). Validates host/port/all resolved IPs once via `url_guard.validate_url()` and dials the validated IP literal directly, eliminating DNS-rebinding TOCTOU while keeping native TLS SNI, cookies, and HTTP/2. |
| `app/url_guard.py` | Strict URL validation, obfuscated IPv4/IPv6 blocking, trust classification (`official_gov`, `gov_affiliated`, `private`, `unverified`), word-boundary sensitive detection (no false positives on `PIN Code` / `Company Name` / `PAN Card` vs `Credit Card`), non-overridable hard-block classifier. |
| `app/browser_service.py` | Isolated per-user multi-tab Playwright `BrowserContext` (`MAX_GLOBAL_SESSIONS=3`, `MAX_TABS_PER_SESSION=6`, idle 300s, TTL 900s), popup guard, safe downloads (allowlist, 10 MB, auto-wiped temp dir), rich multi-signal DOM form inspection, `expected_origin` pinning, hard blocks even when `user_confirmed=True`, zero references to `zk_document`/`zk-vault`. |
| `app/form_matcher.py` | Deterministic multi-signal analyzer (label, associated label, aria, placeholder, nearby helper text, fieldset/section heading, type, autocomplete, options, constraints), duplicate disambiguation (Applicant vs Guardian), public catalogue Vault schema hints. |
| `app/agent_permissions.py` | Deterministic policy engine (`AI proposes -> Policy authorizes -> Executor performs`). Rejects arbitrary JS/forbidden tools, untrusted website source actions, cross-tab access, origin mismatches, hard-blocked fields, wildcards, and unapproved sensitive actions; issues single-use origin-pinned approval tokens and maintains redacted audit logs. |
| `app/sarthi_executor.py` | Live cancellable task registry (`threading.Event`), idempotency dedupe, multi-tab fact extraction & comparison, deterministic no-AI-key operation, `<untrusted_data>` fencing for optional AI summaries. |
| `app/routes_sarthi.py` | Multi-tab browser routes, safe download routes, kill switch, agent task SSE stream, stop, single-use approve, batch execute-fills, redacted audit endpoint. |
| `static/sarthi_bridge.js` | Client-side RAM coordinator merging Source 1 (`autofill.js` unlocked E2EE profile), Source 2 (existing `vault_zk.js` Gateway single-use grants + WebCrypto decrypt), and Source 3 (user edits). |
| `static/sarthi.js` & `static/sarthi.css` | Redesigned graphite/navy + cyan/teal Sarthi operator workspace with resizable browser/agent split, multi-tab strip, expandable real-time activity drawer, Field Matching Preview table, and responsive mobile tabs. |
| `static/portal/` | Synthetic State Merit Scholarship 2026–27 portal + official guidelines tab (with decoy password/OTP/CAPTCHA/card/UPI PIN fields and a prompt-injection trap). |

## Zero-Knowledge Trust Boundary

- `app/browser_service.py` never imports, reads, or references `zk_document` or `zk-vault`.
- AI consent (`ai_consent`), profile consent (`allow_profile`), and Vault Bridge consent (`POST /api/zk-vault/gateway/grants`) remain completely separate.
- Vault Access Gateway grants remain single-use, expiring (`<= 300s`), origin-pinned, non-wildcard, and immediately revocable.
- **Honest relay boundary:** When filling fields via server-hosted Playwright, approved plaintext values pass transiently in backend memory strictly to type into the target tab (never stored in SQLite, never written to audit logs, never sent to AI). For zero-server-relay autofill on external sites, click **Copy Ext Envelope** to use the existing **Samajh MV3 Browser Extension**.

## Deployment Requirements

- **With embedded Chromium (`BROWSER_ENABLED=1`):** Build with `docker build --build-arg INSTALL_PLAYWRIGHT=1 -t samajh .` (1 GB+ RAM recommended; Python package `playwright` + Chromium binary).
- **Free-tier 512 MB hosts (e.g. Render free plan):** Keep `BROWSER_ENABLED=0` and `INSTALL_PLAYWRIGHT=0`; Sarthi honestly reports browser unavailability while chat, form guidance, Explore, Tracker, Vault, and the MV3 Extension Bridge continue working.

## Phase 9 — Performance Optimisations & Beginner-First UX

### Display Modes
- **Simple Mode (default):** Plain-language citizen interface (`static/sarthi_copy.js`, EN + HI + MR starter dictionaries). Hides DOM/grant/session/SSRF jargon, shows the redesigned **Browser Start Page** (verified `.gov.in`/`.nic.in` links from `/api/schemes` & `/api/forms`, safe query-stripped recent sites, 7 popular task shortcuts), **5-step first-time onboarding** (Skip + `?` quick guide), **grouped Form Review** (*Ready to fill*, *Needs your permission*, *Needs your answer*, *Not supported*), 3-part beginner error explanations, and a **collapsible mobile bottom dock** (`Ask Sarthi…` + `Form N` + `Stop`) tested at `360×800`, `390×844`, and `430×932`.
- **Advanced Mode (Settings drawer):** Restores full 4-column `Fields` table, MV3 Extension Envelope copy, tab/session IDs, `Manual` takeover, `End` session kill switch, raw activity timeline with `stage_ms` timings, and live performance metrics. Persisted in `localStorage` (`samajh_sarthi_mode`).

### Performance Optimisations (Zero Security Weakening)
- **Streaming-safe GZip middleware** (`app/main.py`): compresses HTML/CSS/JS/JSON >= 512 B while bypassing `/stream` and `text/event-stream` so SSE events stream unbuffered.
- **Pre-compiled regex matcher** (`app/form_matcher.py`): compiles all synonym word-boundary regexes once at import (`57.91 ms` → `14.07 ms` for 32 fields, **4.1× faster**).
- **Fast DOM signature probe & batched verify** (`app/browser_service.py`): `_FAST_SIG_JS` avoids full 150-node `getComputedStyle` walks on unchanged tabs (`14.2 ms` → `8.3 ms`), `scroll()` skips DOM re-inspection, `fill_batch()` verifies booleans in one JS evaluation (`265.3 ms` → `196.4 ms`), and screenshots use JPEG `quality=58` (`animations="disabled"`).
- **SQLite indexes & WAL tuning** (`app/store.py`): `PRAGMA synchronous=NORMAL`, `temp_store=MEMORY`, `cache_size=-8000`, composite indexes `idx_msg_conv_user_id`, `idx_zk_docs_owner_created`, `idx_profiles_user_updated` (eliminated all `TEMP B-TREE` sorts), read-only `_lock` for profile SELECTs, and cached `list_document_types()`.
- **Frontend boot & streaming** (`static/app.js`, `static/autofill.js`, `static/sarthi.js`): parallelized `/api/health`, deduplicated `GET /api/auth/me` (`2` → `1` call), added `patchStreamingMessage()` to eliminate full chat rebuilds on SSE deltas, and fixed live viewport click coordinate scaling.
- **Service Worker (`static/sw.js`):** bumped to `samajh-shell-v7` including `/sarthi_copy.js`.

### Measured Before / After (Windows dev machine, isolated synthetic portal)
- Wire transfer (`Content-Length`): `644,380 B` → **`297,888 B`** (−53.8%)
- Desktop load (`1440×900`): DCL `2248.4 ms` → **`654.2 ms`**; Load `2778.3 ms` → **`1255.3 ms`**
- Field matching (32 fields): `57.91 ms` → **`14.07 ms`**
- Fill + live verify (9 fields): `265.3 ms` → **`196.4 ms`**
- Agent SSE task total (16 events): `90.4 ms` → **`27.8 ms`**
- Cached DOM inspection: `14.2 ms` → **`8.3 ms`**
- Screenshot JPEG base64: `77,392 B` → **`69,888 B`**
- SQLite `list_doc_types`: `0.408 ms` → **`0.037 ms`**
- Python RSS (with isolated Chromium): `307.8 MB` → **`306.3 MB`**

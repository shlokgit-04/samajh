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

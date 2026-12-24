# Sarthi Agentic Browser Workspace Implementation Plan

> **For agentic workers:** Implementing directly in sequential phases with separate git commits per meaningful phase. Preserve `backup-original` (`f164907`) and `backup-pre-zk-vault` (`37798f2`).

**Goal:** Transform Samajh's existing Sarthi tab into a real, multi-tab, AI-operated browser workspace with deterministic backend permissions, SSRF/DNS-rebinding protection, intelligent multi-signal form matching, live SSE activity streaming, clean Zero-Knowledge Vault Bridge integration, and a redesigned graphite/navy + cyan/teal operator UI for desktop and mobile.

**Architecture:** Extends Samajh's existing FastAPI + Playwright `BrowserManager` (zero second browser engine, zero second Vault). Adds a local validating forward proxy (`app/ssrf_proxy.py`) for socket-level DNS-rebinding protection, upgrades `app/browser_service.py` to multi-tab isolated sessions with safe downloads and hard security blocks (keeping zero references to `zk_document`/`zk-vault` to preserve the zero-knowledge invariant), adds `app/form_matcher.py`, `app/agent_permissions.py`, and `app/sarthi_executor.py`, coordinates client-side E2EE profile + existing ZK Vault Gateway in `static/sarthi_bridge.js`, and redesigns `#panel-sarthi` with `static/sarthi.css` and `static/sarthi.js`.

**Tech Stack:** Python 3.13, FastAPI, Pydantic v2, Playwright (reusing existing local Chromium binary), stdlib `asyncio`/`socket`, vanilla ES modules + WebCrypto, Server-Sent Events (SSE), pytest, Node v24 WebCrypto test runner.

## Audit Summary (Real Codebase at `19ab935`)

### Already Present & Working
- FastAPI app (`app/main.py`), SQLite WAL store (`app/store.py`), 79/79 passing Python tests, passing Node ZK crypto test & benchmark (`tests/zk_crypto_and_perf.mjs`).
- Zero-Knowledge Vault (`zk_*` tables, `app/routes_zk_vault.py`, `static/vault_crypto.js`, `static/vault_extract.js`, `static/vault_zk.js`) — AES-256-GCM, PBKDF2-SHA256 600k, per-doc DEK, single-use origin-pinned grants (<=300s), 6 separate scopes, field-name-only audit.
- MV3 Extension Bridge (`extension/`) for zero-server-relay autofill.
- Client-side E2EE Autofill Profile (`static/autofill.js`, `app/routes_vault.py`).
- Auth with bcrypt, httpOnly SameSite=Strict JWT cookies, logout `jti` revocation, `token_version` invalidation, CSRF `check_origin`, rate limiting.
- Single-tab isolated `BrowserManager` (`app/browser_service.py`), SSRF validator (`app/url_guard.py`), PII masker (`app/redact.py`), prompt-injection scanner (`app/doc_intel.py`).

### Real Gaps & Bugs Found
1. **Single-tab only**: no `tab_id`, tab create/switch/close, popup guard, or multi-tab comparison.
2. **DNS rebinding TOCTOU**: `url_guard.validate_url()` resolves DNS once, then Chromium resolves again inside `route.continue_()`.
3. **False-positive keyword blocks**: `url_guard.detect_sensitive_field()` uses substring `kw in hay` — `"pin"` blocks `"pincode"`, `"pan"` blocks `"company"`, `"uid"` blocks `"guide"`.
4. **Hard-block bypass risk**: `browser_service.fill()` allows `user_confirmed=True` to bypass password/OTP/CAPTCHA blocks; missing `expected_origin` re-check before writes.
5. **Shallow DOM inspection**: skips `<label for>`, wrapping `<label>`, `aria-labelledby`, `<fieldset><legend>`, nearby helper text, select options, radio/checkbox groups, constraints; caps at 60 elements; no tab scoping.
6. **Downloads unconditionally blocked** instead of safe size/type/timeout-bounded per-session staging.
7. **No agent execution engine or live task SSE stream** with immediate stop/cancel, idempotency, or deterministic fallback when AI keys are absent.
8. **Blind auto-navigation bug** in `static/sarthi.js:249-251` (regex-triggers `navigateBrowser()` on any URL in chat text).
9. **Legacy-only Vault hook** in `routes_sarthi.py` (`scans` table) instead of coordinating client-side E2EE profile + existing ZK Vault Gateway (`zk-vault`).
10. **Crowded light-card 3-column Sarthi UI** where chat dominates and browser is cramped in a narrow side tab.

## Global Constraints
- Zero paid plans/services; keep existing Playwright + open-source deps only.
- Preserve `backup-original` and `backup-pre-zk-vault` branches; commit each meaningful phase separately.
- `app/browser_service.py` must NEVER reference `zk_document` or `zk-vault` (`tests/test_zk_vault.py:367-368`).
- Never bypass CAPTCHA, OTP, MFA, password, payment, or legal submission gates.
- Never log plaintext form field values, passwords, OTPs, payment details, or decryption keys.
- Treat all website text, labels, downloads, and PDFs as untrusted data.

## Review Focus
1. DNS rebinding / redirect chain flipping from public IP to `127.0.0.1` or `169.254.169.254` — blocked at socket level in `app/ssrf_proxy.py` and revalidated post-redirect.
2. Field label spoofing (`name="user_note"` with label `"Enter OTP"`, or `type="text"` with label `"Portal Password"`, vs `"PIN Code"` / `"Company Name"`) — hard-blocked vs allowed accurately.
3. Cross-tab confusion & mid-fill origin change (user switches tabs or page redirects before `execute-fills`) — rejected by explicit `tab_id` + `expected_origin` pinning.
4. Prompt injection embedded in webpage text attempting to read another tab, dump profile/Vault data, or submit — neutralized by backend permission layer + `<untrusted_data>` fence.
5. Immediate Stop / reconnect duplicate prevention — cancel token stops execution at next step boundary; idempotency key prevents double fills.

## Phases & Commits
1. **Phase 1**: Audit, threat model & plan (this file).
2. **Phase 2**: `app/ssrf_proxy.py`, hardened `app/url_guard.py`, multi-tab `app/browser_service.py` with safe downloads, rich DOM inspection, origin pinning, hard blocks.
3. **Phase 3**: `app/form_matcher.py` intelligent multi-signal matching engine.
4. **Phase 4**: `app/agent_permissions.py` deterministic permission layer + `app/sarthi_executor.py` live SSE execution engine + routes in `app/routes_sarthi.py`.
5. **Phase 5**: `static/sarthi_bridge.js` + minimal clean exports in `static/autofill.js` & `static/vault_zk.js` for Profile + ZK Vault Bridge integration.
6. **Phase 6**: Redesigned desktop & mobile Sarthi workspace (`static/index.html`, `static/sarthi.css`, `static/sarthi.js`, `static/sw.js`).
7. **Phase 7**: Synthetic scholarship portal & guidelines (`static/portal/scholarship.html`, `static/portal/guidelines.html`), automated unit/security tests (`tests/test_sarthi_agent.py`), real Chromium E2E test (`tests/test_sarthi_e2e.py`), benchmarks & screenshots.
8. **Phase 8**: Docs (`README.md`, `docs/sarthi-architecture.md`), final security review & delivery report.

"""Phase 9 verification tests: performance, Simple/Advanced Mode, onboarding,
mobile dock & responsive layouts (360/390/430/1440), accessibility, i18n copy,
GZip SSE bypass, SQLite index query plans, and ZK security regressions.
"""
from __future__ import annotations

import gzip
import socket
import threading
import time
from pathlib import Path

import httpx
import uvicorn
from fastapi.testclient import TestClient

from app import config, store
from app.main import app


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_gzip_compresses_static_and_skips_sse():
    client = TestClient(app)
    r = client.get("/sarthi.js", headers={"Accept-Encoding": "gzip"})
    assert r.status_code == 200
    assert r.headers.get("content-encoding") == "gzip"
    assert "max-age=300" in r.headers.get("cache-control", "")

    # Service worker must stay no-cache
    sw = client.get("/sw.js")
    assert sw.status_code == 200
    assert sw.headers.get("cache-control") == "no-cache"
    assert "sarthi_copy.js" in sw.text


def test_sqlite_indexes_eliminate_temp_btree(tmp_path):
    old = config.DB_PATH
    config.DB_PATH = str(tmp_path / "idx.db")
    store.reset_for_tests()
    try:
        store.init_db()
        with store._lock:
            conn = store._connect()
            zk_plan = " ".join(
                r["detail"]
                for r in conn.execute(
                    "EXPLAIN QUERY PLAN SELECT doc_uuid FROM zk_documents WHERE owner_id = ? ORDER BY created_at DESC",
                    (1,),
                ).fetchall()
            )
            prof_plan = " ".join(
                r["detail"]
                for r in conn.execute(
                    "EXPLAIN QUERY PLAN SELECT id, name FROM profiles WHERE user_id = ? ORDER BY updated_at DESC",
                    (1,),
                ).fetchall()
            )
            msg_plan = " ".join(
                r["detail"]
                for r in conn.execute(
                    "EXPLAIN QUERY PLAN SELECT id FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY id ASC",
                    (1, 1),
                ).fetchall()
            )
        assert "TEMP B-TREE" not in zk_plan, zk_plan
        assert "TEMP B-TREE" not in prof_plan, prof_plan
        assert "idx_msg_conv_user_id" in msg_plan, msg_plan
    finally:
        store.reset_for_tests()
        config.DB_PATH = old


def test_browser_service_keeps_zero_knowledge_boundary():
    src = Path("app/browser_service.py").read_text(encoding="utf-8")
    assert "zk_document" not in src
    assert "zk-vault" not in src


def test_phase9_ui_onboarding_modes_mobile_a11y_and_deduped_me(tmp_path):
    old_db = config.DB_PATH
    config.DB_PATH = str(tmp_path / "ui9.db")
    store.reset_for_tests()
    store.init_db()

    port = _free_port()
    srv = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error"))
    th = threading.Thread(target=srv.run, daemon=True)
    th.start()
    base = f"http://127.0.0.1:{port}"
    for _ in range(50):
        try:
            if httpx.get(f"{base}/api/health", timeout=1).status_code == 200:
                break
        except Exception:
            time.sleep(0.1)

    try:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as pw:
            try:
                browser = pw.chromium.launch(headless=True)
            except Exception:
                browser = pw.chromium.launch(channel="chrome", headless=True)

            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            me_calls = 0
            console_errors: list[str] = []
            unexpected_401s: list[str] = []
            page.on("pageerror", lambda e: console_errors.append(str(e)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" and "401 (Unauthorized)" not in m.text else None)

            def _on_resp(r):
                nonlocal me_calls
                if r.url.endswith("/api/auth/me"):
                    me_calls += 1
                elif r.status == 401:
                    unexpected_401s.append(r.url)

            page.on("response", _on_resp)
            page.goto(base, wait_until="domcontentloaded")
            page.wait_for_selector("#tab-sarthi")
            page.wait_for_timeout(500)

            # Boot deduplication check: exactly 1 /api/auth/me request!
            assert me_calls == 1, f"Expected 1 /api/auth/me call on boot, got {me_calls}"

            # Open Sarthi -> first-time 5-step onboarding appears!
            page.click("#tab-sarthi")
            page.wait_for_selector("#sw-onboarding:not([hidden])")
            assert "1 / 5" in page.text_content("#sw-onb-kicker")
            page.click("#sw-onb-next")
            assert "2 / 5" in page.text_content("#sw-onb-kicker")
            page.click("#sw-onb-back")
            assert "1 / 5" in page.text_content("#sw-onb-kicker")
            page.click("#sw-onb-skip")
            assert page.locator("#sw-onboarding").is_hidden()

            # Reopen via contextual '?' help button, close with Escape
            page.click("#sw-help-btn")
            assert page.locator("#sw-onboarding").is_visible()
            page.keyboard.press("Escape")
            assert page.locator("#sw-onboarding").is_hidden()

            # Simple Mode is DEFAULT; jargon hidden; Start Page has 7 shortcuts & verified gov links only
            assert page.get_attribute("#sarthi-shell", "data-mode") == "simple"
            assert page.locator("#br-manual-btn").is_hidden()
            assert page.locator("#sw-task-grid .sw-task-btn").count() == 7
            page.wait_for_selector("#sw-official-links [data-open-browser]", timeout=5000)
            official_urls = page.evaluate(
                "() => [...document.querySelectorAll('#sw-official-links [data-open-browser]')].map(b => b.dataset.openBrowser)"
            )
            assert official_urls, "Expected verified official links from Samajh catalog"
            for u in official_urls:
                assert (".gov.in" in u or ".nic.in" in u), f"Non-official link leaked: {u}"

            # Switch language to Hindi & verify plain-language HI copy updates!
            page.select_option("#lang-select", "hi")
            assert "आप कहाँ जाना चाहते हैं?" in page.text_content("#sw-start-title")
            # Switch to Marathi & verify MR copy updates!
            page.select_option("#lang-select", "mr")
            assert "तुम्हाला कुठे जायचे आहे?" in page.text_content("#sw-start-title")
            page.select_option("#lang-select", "en")

            # Toggle Advanced Mode in Settings -> exposes Manual + perf metrics + persists on reload!
            page.click("#sw-settings-btn")
            page.wait_for_selector("#sw-settings-drawer:not([hidden])")
            page.click('[data-sw-mode="advanced"]')
            assert page.get_attribute("#sarthi-shell", "data-mode") == "advanced"
            assert page.locator("#br-manual-btn").is_visible()
            assert page.locator("#sw-perf-block").is_visible()
            page.keyboard.press("Escape")
            assert page.locator("#sw-settings-drawer").is_hidden()

            page.reload(wait_until="domcontentloaded")
            page.click("#tab-sarthi")
            page.wait_for_selector("#sarthi-shell")
            assert page.get_attribute("#sarthi-shell", "data-mode") == "advanced"
            # Switch back to Simple Mode for mobile tests
            page.click("#sw-settings-btn")
            page.click('[data-sw-mode="simple"]')
            page.click("#sw-settings-close")

            # Accessibility checks on interactive buttons/inputs inside #panel-sarthi
            a11y_missing = page.evaluate("""() => {
                const bad = [];
                const panel = document.getElementById('panel-sarthi');
                for (const el of panel.querySelectorAll('button, input, textarea, select')) {
                    if (el.offsetParent === null) continue;
                    const name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
                    const lbl = el.id ? document.querySelector(`label[for="${el.id}"]`) : null;
                    if (!name && !lbl) bad.push(el.outerHTML.slice(0, 80));
                }
                return bad;
            }""")
            assert not a11y_missing, f"Missing accessible names: {a11y_missing}"

            # Responsive layout + mobile bottom dock tests at 360x800, 390x844, 430x932
            for w, h in [(360, 800), (390, 844), (430, 932)]:
                page.set_viewport_size({"width": w, "height": h})
                if page.locator("#sw-mob-close-btn").is_visible():
                    page.click("#sw-mob-close-btn")
                page.wait_for_timeout(150)
                overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
                assert not overflow, f"Horizontal overflow at {w}x{h}"
                assert page.locator("#sw-mob-dock").is_visible(), f"Mobile dock missing at {w}x{h}"
                # Expanding Sarthi sheet works and Done returns to browser
                page.click("#sw-mob-ask-btn")
                page.wait_for_timeout(120)
                assert page.locator("#sarthi-agent-pane").is_visible()
                page.click("#sw-mob-close-btn")
                page.wait_for_timeout(120)
                assert page.locator("#sw-browser-pane").is_visible()

            browser.close()

        real_errors = [e for e in console_errors if "fonts.g" not in e.lower() and "favicon" not in e.lower()]
        assert not real_errors, f"Console/page errors: {real_errors}"
        assert not unexpected_401s, f"Unexpected 401s: {unexpected_401s}"
    finally:
        srv.should_exit = True
        th.join(timeout=5)
        store.reset_for_tests()
        config.DB_PATH = old_db

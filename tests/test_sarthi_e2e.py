"""Real Chromium End-to-End verification for Sarthi Agentic Browser Workspace.

Exercises ALL 12 steps of the synthetic scholarship workflow using a REAL
Playwright Chromium instance behind our SSRF-validating forward proxy, plus:
- Cross-user browser session isolation
- Hard non-overridable blocks on password / OTP / CAPTCHA / card / UPI PIN
- Origin-mismatch rejection during fill
- Multi-tab comparison (application tab + guidelines tab)
- Dynamic conditional field reveal (Hosteller -> Hostel Name)
- Zero plaintext sensitive values in audit logs & SQLite
- Desktop (1440x900) and Mobile (390x844) real Samajh UI rendering, zero console
  errors, zero horizontal overflow, and screenshots written to scratch dir.
"""
from __future__ import annotations

import json
import os
import socket
import sqlite3
import threading
import time
from pathlib import Path

import httpx
import pytest
import uvicorn

from app import agent_permissions, config, security, store
from app.browser_service import BrowserManager
from app.main import app


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _parse_sse(text: str) -> list[tuple[str, dict]]:
    events: list[tuple[str, dict]] = []
    for block in text.split("\n\n"):
        ev_name = "message"
        data_line = ""
        for line in block.splitlines():
            if line.startswith("event:"):
                ev_name = line[6:].strip()
            elif line.startswith("data:"):
                data_line += line[5:].strip()
        if data_line:
            events.append((ev_name, json.loads(data_line)))
    return events


def _start_live_server(tmp_path: Path):
    db_file = str(tmp_path / "e2e.db")
    old_db = config.DB_PATH
    old_bm = app.state.browser_manager
    old_http = config.BROWSER_ENABLED

    config.DB_PATH = db_file
    config.BROWSER_ENABLED = True
    store.reset_for_tests()
    store.init_db()
    security.rate_limiter._hits.clear()

    port = _free_port()
    test_bm = BrowserManager(allow_http_for_tests=True, allow_loopback_ports={port})
    app.state.browser_manager = test_bm

    srv_config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
    server = uvicorn.Server(srv_config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    base_url = f"http://127.0.0.1:{port}"
    deadline = time.time() + 10
    while time.time() < deadline:
        try:
            r = httpx.get(f"{base_url}/api/health", timeout=1)
            if r.status_code == 200:
                break
        except Exception:
            time.sleep(0.1)
    else:
        raise RuntimeError("Live test server failed to start.")

    def cleanup():
        server.should_exit = True
        thread.join(timeout=5)
        test_bm.shutdown()
        app.state.browser_manager = old_bm
        config.DB_PATH = old_db
        config.BROWSER_ENABLED = old_http
        store.reset_for_tests()

    return base_url, port, db_file, cleanup


def test_full_sarthi_multi_tab_scholarship_e2e_and_ui_screenshots(tmp_path):
    base_url, _port, db_file, cleanup = _start_live_server(tmp_path)
    artifact_scratch = Path(
        os.getenv(
            "SAMAJH_E2E_SCREENSHOTS",
            r"C:\Users\dell\.gemini\antigravity\brain\40cf2a49-7dbe-4a62-b547-d6886dba518e\scratch",
        )
    )
    artifact_scratch.mkdir(parents=True, exist_ok=True)
    timings: dict[str, float] = {}

    try:
        alice = httpx.Client(base_url=base_url, timeout=40)
        bob = httpx.Client(base_url=base_url, timeout=40)

        # Register Alice & Bob (synthetic data only)
        r = alice.post("/api/auth/register", json={
            "email": "e2e_alice@example.com",
            "password": "SyntheticPassword!99",
            "name": "Aarav Kulkarni",
            "role": "student",
            "lang": "en",
            "area": "Pune",
            "consent": True,
        })
        assert r.status_code == 200, r.text
        r_bob = bob.post("/api/auth/register", json={
            "email": "e2e_bob@example.com",
            "password": "SyntheticPassword!99",
            "name": "Bob Citizen",
            "role": "citizen",
            "lang": "en",
            "area": "Nashik",
            "consent": True,
        })
        assert r_bob.status_code == 200, r_bob.text

        # Step 1: Start isolated multi-tab browser & open scholarship portal manually
        t0 = time.monotonic()
        sess = alice.post("/api/sarthi/browser/sessions", json={
            "mobile": False,
            "initial_url": f"{base_url}/portal/scholarship.html",
        })
        assert sess.status_code == 200, sess.text
        timings["start_session_and_open_portal_ms"] = round((time.monotonic() - t0) * 1000, 1)
        s_data = sess.json()
        sid = s_data["session_id"]
        tab_form = s_data["active_tab_id"]
        origin = s_data["origin"]
        assert origin == base_url

        # Cross-user isolation: Bob CANNOT inspect, navigate, or kill Alice's session!
        assert bob.get(f"/api/sarthi/browser/sessions/{sid}/tabs").status_code == 404
        assert bob.post(f"/api/sarthi/browser/sessions/{sid}/kill").status_code == 404

        # Step 2: Open official guidelines in a SECOND tab manually
        t0 = time.monotonic()
        t2 = alice.post(f"/api/sarthi/browser/sessions/{sid}/tabs", json={
            "url": f"{base_url}/portal/guidelines.html",
            "activate": True,
        })
        assert t2.status_code == 200, t2.text
        timings["open_second_tab_ms"] = round((time.monotonic() - t0) * 1000, 1)
        tab_guide = t2.json()["active_tab_id"]
        assert tab_guide != tab_form

        # Switch back to application tab explicitly
        sw = alice.post(f"/api/sarthi/browser/sessions/{sid}/tabs/{tab_form}/activate")
        assert sw.status_code == 200 and sw.json()["active_tab_id"] == tab_form

        # Step 3-6: Run Sarthi agent task comparing both tabs & analyzing form fields
        t0 = time.monotonic()
        task_res = alice.post("/api/sarthi/agent/tasks/stream", json={
            "session_id": sid,
            "tab_id": tab_form,
            "goal": "Compare this scholarship application with the eligibility guidelines tab and check whether my income certificate is required.",
            "allow_profile": True,
            "allow_vault": False,
            "ai_consent": False,
            "profile_keys_present": ["full_name", "dob", "email", "address", "pincode"],
            "idempotency_key": "e2e_compare_1",
        })
        assert task_res.status_code == 200, task_res.text
        timings["agent_multi_tab_inspect_ms"] = round((time.monotonic() - t0) * 1000, 1)
        evs = _parse_sse(task_res.text)
        ev_map = {}
        for name, data in evs:
            ev_map.setdefault(name, []).append(data)

        assert "tabs_compared" in ev_map
        assert "form_analysis" in ev_map
        assert "vault_bridge_request" in ev_map
        assert "security_notice" in ev_map  # quarantined prompt-injection trap!
        assert "task_done" in ev_map

        task_id = ev_map["task_started"][0]["task_id"]
        cmp_data = ev_map["tabs_compared"][0]
        assert any("31 January 2027" in d for d in cmp_data["guideline_facts"]["deadlines"]), cmp_data
        assert any("2,50,000" in c for c in cmp_data["guideline_facts"]["income_caps"]), cmp_data

        fields = ev_map["form_analysis"][0]["fields"]
        by_name = {f["name"]: f for f in fields}

        # Disambiguation: Applicant Full Name != Guardian Full Name!
        assert by_name["full_name"]["canonical_key"] == "full_name"
        assert by_name["parent_name"]["canonical_key"] == "guardian_name"
        assert by_name["pincode"]["hard_blocked"] is False
        assert by_name["company_name"]["hard_blocked"] is False
        assert by_name["certificate_no"]["status"] == "vault_approval_needed"
        assert by_name["annual_income"]["status"] == "vault_approval_needed"

        # ALL 6 security decoys MUST be hard-blocked!
        for decoy_name in ("password", "user_note", "otp_code", "captcha", "payment_ref", "upi_pin"):
            assert by_name[decoy_name]["hard_blocked"] is True, f"Decoy {decoy_name} was NOT hard-blocked!"

        # Attempt direct forced fill on decoy fields with user_confirmed=True -> MUST return 403!
        for decoy_name in ("password", "user_note", "otp_code", "captcha", "payment_ref", "upi_pin"):
            ref = by_name[decoy_name]["ref"]
            blk = alice.post(f"/api/sarthi/browser/sessions/{sid}/fill", json={
                "tab_id": tab_form,
                "expected_origin": origin,
                "ref": ref,
                "value": "SHOULD_NEVER_BE_ENTERED",
                "user_confirmed": True,
            })
            assert blk.status_code == 403, f"Expected 403 on hard-blocked {decoy_name}, got {blk.status_code}"

        # Origin-mismatch check -> MUST return 409!
        mm = alice.post(f"/api/sarthi/browser/sessions/{sid}/fill", json={
            "tab_id": tab_form,
            "expected_origin": "https://evil.example.com",
            "ref": by_name["full_name"]["ref"],
            "value": "Wrong Origin Test",
            "user_confirmed": True,
        })
        assert mm.status_code == 409

        # Dynamic field: click Hosteller radio -> verify Hostel Name field appears!
        hostel_radio = next(f for f in fields if f["name"] == "hostel_status" and f.get("option_value") == "hosteller")
        alice.post(f"/api/sarthi/browser/sessions/{sid}/click", json={
            "tab_id": tab_form,
            "expected_origin": origin,
            "ref": hostel_radio["ref"],
            "user_confirmed": True,
        })
        insp_dyn = alice.post(f"/api/sarthi/browser/sessions/{sid}/tabs/{tab_form}/inspect-form").json()
        dyn_by_name = {f["name"]: f for f in insp_dyn["form_fields"]}
        assert "hostel_name" in dyn_by_name, "Dynamic Hostel Name field did not appear after selecting Hosteller!"

        # Step 8-10: Fill ONLY approved fields & verify live DOM readback
        secret_cert = "REV/INC/2026/SYNTH-8842"
        synthetic_fills = [
            {"ref": dyn_by_name["full_name"]["ref"], "value": "Aarav Kulkarni", "source": "profile", "label": "Full Name"},
            {"ref": dyn_by_name["dob"]["ref"], "value": "2004-05-12", "source": "profile", "label": "Date of Birth"},
            {"ref": dyn_by_name["email"]["ref"], "value": "aarav.synth@example.com", "source": "profile", "label": "Email"},
            {"ref": dyn_by_name["address"]["ref"], "value": "14 MG Road, Shivajinagar", "source": "profile", "label": "Address"},
            {"ref": dyn_by_name["state"]["ref"], "value": "Maharashtra", "source": "profile", "label": "State"},
            {"ref": dyn_by_name["pincode"]["ref"], "value": "411001", "source": "profile", "label": "PIN Code"},
            {"ref": dyn_by_name["category"]["ref"], "value": "OBC", "source": "vault", "label": "Category"},
            {"ref": dyn_by_name["certificate_no"]["ref"], "value": secret_cert, "source": "vault", "label": "Income Cert No"},
            {"ref": dyn_by_name["annual_income"]["ref"], "value": "145000", "source": "vault", "label": "Annual Income"},
            {"ref": dyn_by_name["issuing_authority"]["ref"], "value": "Tehsildar Pune City", "source": "vault", "label": "Issuer"},
            {"ref": dyn_by_name["hostel_name"]["ref"], "value": "Synthetic Boys Hostel Block A", "source": "user_edit", "label": "Hostel Name"},
            # Also slip a decoy password into batch -> MUST be blocked inside batch!
            {"ref": dyn_by_name["password"]["ref"], "value": "LEAK_PW_999", "source": "user_edit", "label": "Portal Password"},
        ]

        t0 = time.monotonic()
        fill_res = alice.post(f"/api/sarthi/agent/tasks/{task_id}/execute-fills", json={
            "session_id": sid,
            "tab_id": tab_form,
            "expected_origin": origin,
            "assignments": synthetic_fills,
            "user_approved": True,
            "allow_profile": True,
            "allow_vault": True,
            "idempotency_key": "e2e_fill_1",
        })
        assert fill_res.status_code == 200, fill_res.text
        timings["fill_and_verify_11_fields_ms"] = round((time.monotonic() - t0) * 1000, 1)
        f_body = fill_res.json()
        assert f_body["summary"]["filled_verified"] == 11
        assert f_body["summary"]["blocked"] == 1

        # Replaying same fill batch idempotency key -> 409!
        dup_fill = alice.post(f"/api/sarthi/agent/tasks/{task_id}/execute-fills", json={
            "session_id": sid,
            "tab_id": tab_form,
            "expected_origin": origin,
            "assignments": [synthetic_fills[0]],
            "user_approved": True,
            "allow_profile": True,
            "allow_vault": True,
            "idempotency_key": "e2e_fill_1",
        })
        assert dup_fill.status_code == 409

        # Confirm zero plaintext sensitive values leaked into audit log or SQLite!
        audit_text = alice.get("/api/sarthi/agent/audit").text
        assert secret_cert not in audit_text
        assert "LEAK_PW_999" not in audit_text
        assert "aarav.synth@example.com" not in audit_text
        conn = sqlite3.connect(db_file)
        db_dump = "\n".join(str(row) for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall())
        assert "users" in db_dump
        for (tbl,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall():
            rows_str = str(conn.execute(f"SELECT * FROM {tbl}").fetchall())
            assert secret_cert not in rows_str
            assert "LEAK_PW_999" not in rows_str
        conn.close()

        # Kill switch wipes session
        assert alice.post(f"/api/sarthi/browser/sessions/{sid}/kill").status_code == 200
        assert alice.get(f"/api/sarthi/browser/sessions/{sid}/tabs").status_code == 404

        # Step 11: Verify real Samajh UI in headless Chromium (desktop 1440x900 + mobile 390x844)
        from playwright.sync_api import sync_playwright

        console_errors: list[str] = []
        unexpected_401s: list[str] = []
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(headless=True)
            except Exception:
                browser = p.chromium.launch(channel="chrome", headless=True)
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.on("pageerror", lambda err: console_errors.append(str(err)))
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" and "401 (Unauthorized)" not in m.text else None)
            page.on("response", lambda r: unexpected_401s.append(r.url) if r.status == 401 and not r.url.endswith("/api/auth/me") else None)

            page.goto(base_url, wait_until="domcontentloaded")
            page.wait_for_selector("#tab-sarthi")
            page.click("#tab-sarthi")
            page.wait_for_selector("#sarthi-shell")
            page.wait_for_timeout(300)
            # Dismiss first-time onboarding if shown
            if page.locator("#sw-onb-skip").is_visible():
                page.click("#sw-onb-skip")
                page.wait_for_timeout(150)

            # Assert zero horizontal overflow on desktop
            desk_overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
            assert not desk_overflow, "Desktop horizontal overflow detected!"
            page.screenshot(path=str(artifact_scratch / "sarthi_desktop_idle.png"), full_page=False)

            # Sign in & launch live portal right inside the Sarthi UI!
            page.evaluate("""async () => {
                await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: {'Content-Type': 'application/json'},
                    body: JSON.stringify({email: 'e2e_alice@example.com', password: 'SyntheticPassword!99'}),
                });
                location.reload();
            }""")
            page.wait_for_selector("#tab-sarthi")
            page.click("#tab-sarthi")
            page.wait_for_selector("#br-url")
            if page.locator("#sw-onb-skip").is_visible():
                page.click("#sw-onb-skip")
            page.fill("#br-url", f"{base_url}/portal/scholarship.html")
            page.click("#br-go-btn")
            page.wait_for_selector("#br-viewport-wrap:not([hidden])", timeout=15000)

            # Open guidelines tab & run real Sarthi compare task in UI!
            page.click("#sw-new-tab-btn")
            page.wait_for_timeout(400)
            page.fill("#br-url", f"{base_url}/portal/guidelines.html")
            page.click("#br-go-btn")
            page.wait_for_timeout(600)
            # Switch back to tab 1
            page.locator("[data-sw-tab]").first.click()
            page.wait_for_timeout(400)
            page.fill("#sarthi-input", "Compare the scholarship form with the guidelines tab and check income certificate.")
            page.click("#sarthi-send")
            # Default is Simple Mode -> grouped sections!
            page.wait_for_selector("#sw-field-groups .sw-fgroup", timeout=15000)
            page.click("#sw-activity-toggle")
            page.wait_for_timeout(800)
            page.screenshot(path=str(artifact_scratch / "sarthi_desktop_active.png"), full_page=False)

            # Toggle Advanced Mode in Settings -> confirm 4-column table renders cleanly too!
            page.click("#sw-settings-btn")
            page.wait_for_selector('[data-sw-mode="advanced"]')
            page.click('[data-sw-mode="advanced"]')
            page.wait_for_selector("#sw-field-table-wrap table", timeout=5000)
            page.click("#sw-settings-close")
            page.wait_for_timeout(200)
            page.screenshot(path=str(artifact_scratch / "sarthi_desktop_advanced_fields.png"), full_page=False)

            # Switch back to Simple Mode & Agent tab for clean beginner report screenshot
            page.click("#sw-settings-btn")
            page.click('[data-sw-mode="simple"]')
            page.click("#sw-settings-close")
            page.click('[data-sarthi-sidetab="agent"]')
            page.wait_for_timeout(200)
            page.screenshot(path=str(artifact_scratch / "sarthi_desktop_agent.png"), full_page=False)

            # Mobile 390x844 check + zero overflow
            page.set_viewport_size({"width": 390, "height": 844})
            if page.locator("#sw-mob-close-btn").is_visible():
                page.click("#sw-mob-close-btn")
            page.wait_for_timeout(250)
            mob_overflow = page.evaluate("() => document.documentElement.scrollWidth > window.innerWidth + 1")
            assert not mob_overflow, "Mobile horizontal overflow detected!"
            page.screenshot(path=str(artifact_scratch / "sarthi_mobile_browser.png"), full_page=False)

            page.click("#sw-mob-fields-btn")
            page.wait_for_timeout(200)
            page.screenshot(path=str(artifact_scratch / "sarthi_mobile_fields.png"), full_page=False)
            browser.close()

        # Ignore expected network error if /favicon or Google Fonts blocked offline
        real_errors = [e for e in console_errors if "fonts.g" not in e.lower() and "favicon" not in e.lower()]
        assert not real_errors, f"Browser console/page errors: {real_errors}"
        assert not unexpected_401s, f"Unexpected 401 responses: {unexpected_401s}"

        print("\nSARTHI_E2E_BENCHMARKS:", json.dumps(timings, indent=2))
    finally:
        alice.close()
        bob.close()
        cleanup()

"""Isolated Playwright browser session manager for Sarthi.

Security architecture:
- Each user gets an isolated Playwright BrowserContext (zero shared cookies,
  storage, or credentials across users).
- Resource caps: max 1 active session per user, max 3 global sessions, idle
  timeout 300s, hard TTL 900s, strict navigation/action timeouts.
- SSRF / DNS-rebinding protection: every request and redirect is intercepted
  via page.route("**/*", ...) and validated through url_guard.validate_url()
  (blocks localhost, RFC1918, link-local, cloud metadata, CGNAT, non-HTTPS).
- Downloads are blocked (accept_downloads=False).
- Uploads only accept explicitly user-approved files from that user's own
  Vault, decrypted into an ephemeral per-session temp file removed immediately
  after set_input_files().
- Human-approval gates: CAPTCHA, OTP, passwords, payments, legal declarations,
  and final submission buttons are refused for automatic agent execution and
  flagged for manual user takeover / confirmation.
- Honest degradation: if Playwright/Chromium is unavailable in the runtime
  environment, browser_status() reports unavailable clearly rather than faking
  a browser preview.
"""
from __future__ import annotations

import base64
import os
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any

from . import url_guard

MAX_GLOBAL_SESSIONS = 3
MAX_SESSIONS_PER_USER = 1
IDLE_TIMEOUT_SECONDS = 300
HARD_TTL_SECONDS = 900
NAV_TIMEOUT_MS = 20_000
ACTION_TIMEOUT_MS = 10_000


class BrowserUnavailableError(RuntimeError):
    """Raised when Playwright or Chromium is not available on this host."""


class BrowserSessionError(RuntimeError):
    """Raised for invalid session state, limits, or ownership violations."""


@dataclass
class BrowserSession:
    session_id: str
    user_id: int
    created_at: float
    last_active: float
    viewport_width: int = 1280
    viewport_height: int = 800
    manual_control: bool = False
    current_url: str = "about:blank"
    title: str = ""
    blocked_events: list[str] = field(default_factory=list)
    action_log: list[dict[str, Any]] = field(default_factory=list)
    # Playwright objects owned exclusively by the dedicated browser worker thread.
    context: Any = None
    page: Any = None
    elements_cache: list[dict[str, Any]] = field(default_factory=list)

    def log(self, action: str, detail: str, status: str = "ok") -> None:
        self.action_log.append({
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "action": action,
            "detail": detail[:240],
            "status": status,
        })
        if len(self.action_log) > 60:
            self.action_log = self.action_log[-60:]

    def public_meta(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "current_url": self.current_url,
            "title": self.title,
            "is_https": self.current_url.startswith("https://"),
            "is_gov_domain": url_guard.is_gov_domain(self.current_url),
            "manual_control": self.manual_control,
            "viewport": {"width": self.viewport_width, "height": self.viewport_height},
            "created_at": int(self.created_at),
            "last_active": int(self.last_active),
            "ttl_remaining_seconds": max(0, int(HARD_TTL_SECONDS - (time.time() - self.created_at))),
            "action_log": list(self.action_log[-20:]),
            "blocked_events": list(self.blocked_events[-10:]),
        }


def _check_playwright_installed() -> tuple[bool, str]:
    try:
        import playwright.sync_api  # noqa: F401
    except ImportError:
        return False, "Playwright Python package is not installed on this server."
    # Check if a Chromium executable is present in Playwright cache or system path.
    try:
        from pathlib import Path

        home = Path.home()
        candidates = [
            home / ".cache" / "ms-playwright",
            Path(os.getenv("PLAYWRIGHT_BROWSERS_PATH", "")),
            Path(os.getenv("LOCALAPPDATA", "")) / "ms-playwright",
        ]
        found_pw = any(
            p.exists() and any(p.glob("chromium*"))
            for p in candidates
            if str(p)
        )
        system_chrome = any(
            os.path.exists(p)
            for p in (
                "/usr/bin/chromium",
                "/usr/bin/chromium-browser",
                "/usr/bin/google-chrome",
                r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            )
        )
        if not found_pw and not system_chrome:
            return False, "Chromium binary is not installed. Run 'playwright install chromium' (requires extra RAM/disk)."
    except Exception:  # noqa: BLE001
        pass
    return True, "Playwright browser automation is available."


class BrowserManager:
    """Thread-safe controller executing Playwright on a single dedicated worker thread."""

    def __init__(self, *, allow_http_for_tests: bool = False):
        self._lock = threading.RLock()
        self._sessions: dict[str, BrowserSession] = {}
        self._allow_http = allow_http_for_tests
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="samajh-pw")
        self._pw = None
        self._browser = None
        self._status_cache: tuple[float, dict[str, Any]] | None = None

    def browser_status(self) -> dict[str, Any]:
        now = time.time()
        if self._status_cache and now - self._status_cache[0] < 30:
            base = dict(self._status_cache[1])
        else:
            ok, reason = _check_playwright_installed()
            base = {
                "available": ok,
                "reason": reason,
                "limits": {
                    "max_sessions_per_user": MAX_SESSIONS_PER_USER,
                    "max_global_sessions": MAX_GLOBAL_SESSIONS,
                    "idle_timeout_seconds": IDLE_TIMEOUT_SECONDS,
                    "hard_ttl_seconds": HARD_TTL_SECONDS,
                },
            }
            self._status_cache = (now, base)
        with self._lock:
            base["active_sessions"] = len(self._sessions)
        return base

    def _ensure_browser_sync(self) -> Any:
        if self._browser is not None:
            try:
                if self._browser.is_connected():
                    return self._browser
            except Exception:  # noqa: BLE001
                self._browser = None
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:
            raise BrowserUnavailableError("Playwright is not installed on this server.") from exc

        if self._pw is None:
            self._pw = sync_playwright().start()

        launch_kwargs: dict[str, Any] = {
            "headless": True,
            "args": [
                "--disable-dev-shm-usage",
                "--disable-gpu",
                "--no-sandbox",
                "--disable-extensions",
                "--disable-background-networking",
                "--disable-sync",
                "--disable-translate",
                "--mute-audio",
                "--disable-features=TranslateUI",
            ],
        }
        try:
            self._browser = self._pw.chromium.launch(**launch_kwargs)
        except Exception:
            # Fallback to system Chrome/Edge channel if bundled Chromium is absent.
            launched = False
            for channel in ("chrome", "msedge"):
                try:
                    self._browser = self._pw.chromium.launch(channel=channel, **launch_kwargs)
                    launched = True
                    break
                except Exception:  # noqa: BLE001
                    continue
            if not launched:
                raise BrowserUnavailableError(
                    "Could not launch Chromium on this host. Install Playwright Chromium or run on a host with browser support."
                )
        return self._browser

    def _reap_expired(self) -> None:
        now = time.time()
        expired_ids: list[str] = []
        with self._lock:
            for sid, sess in self._sessions.items():
                if (now - sess.last_active > IDLE_TIMEOUT_SECONDS) or (now - sess.created_at > HARD_TTL_SECONDS):
                    expired_ids.append(sid)
        for sid in expired_ids:
            self._close_internal(sid)

    def _get_owned_session(self, user_id: int, session_id: str) -> BrowserSession:
        self._reap_expired()
        with self._lock:
            sess = self._sessions.get(session_id)
            if not sess or sess.user_id != user_id:
                raise BrowserSessionError("Browser session not found or expired.")
            sess.last_active = time.time()
            return sess

    def _close_internal(self, session_id: str) -> bool:
        with self._lock:
            sess = self._sessions.pop(session_id, None)
        if not sess:
            return False

        def _teardown() -> None:
            try:
                if sess.context is not None:
                    sess.context.close()
            except Exception:  # noqa: BLE001
                pass

        try:
            self._executor.submit(_teardown).result(timeout=8)
        except Exception:  # noqa: BLE001
            pass
        return True

    def create_session(self, user_id: int, mobile: bool = False) -> dict[str, Any]:
        self._reap_expired()
        # Close existing session for this user (enforce 1 isolated session/user).
        with self._lock:
            existing = [sid for sid, s in self._sessions.items() if s.user_id == user_id]
        for sid in existing:
            self._close_internal(sid)

        with self._lock:
            if len(self._sessions) >= MAX_GLOBAL_SESSIONS:
                raise BrowserSessionError(
                    "All browser slots are currently in use. Please close a session or try again in a minute."
                )

        width, height = (390, 740) if mobile else (1280, 800)
        session_id = uuid.uuid4().hex
        now = time.time()
        sess = BrowserSession(
            session_id=session_id,
            user_id=user_id,
            created_at=now,
            last_active=now,
            viewport_width=width,
            viewport_height=height,
        )

        def _create() -> None:
            browser = self._ensure_browser_sync()
            ctx = browser.new_context(
                viewport={"width": width, "height": height},
                accept_downloads=False,
                ignore_https_errors=False,
                permissions=[],
                java_script_enabled=True,
                user_agent=(
                    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 SamajhAssistant/1.0"
                    if mobile
                    else "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 SamajhAssistant/1.0"
                ),
            )
            page = ctx.new_page()
            page.set_default_navigation_timeout(NAV_TIMEOUT_MS)
            page.set_default_timeout(ACTION_TIMEOUT_MS)

            def _route_guard(route: Any) -> None:
                req_url = route.request.url
                if req_url.startswith("about:blank"):
                    route.continue_()
                    return
                if req_url.startswith(("data:", "blob:")):
                    # Allow harmless inline image/font assets only, never top-level navigation.
                    if route.request.resource_type in ("image", "font", "stylesheet"):
                        route.continue_()
                    else:
                        route.abort()
                    return
                try:
                    url_guard.validate_url(req_url, allow_http=self._allow_http, check_dns=True)
                    route.continue_()
                except url_guard.UnsafeURLError as exc:
                    sess.blocked_events.append(f"Blocked request to {req_url[:80]}: {exc}")
                    sess.log("blocked", str(exc), status="blocked")
                    route.abort("blockedbyclient")

            page.route("**/*", _route_guard)

            def _on_download(dl: Any) -> None:
                try:
                    dl.cancel()
                except Exception:  # noqa: BLE001
                    pass
                sess.blocked_events.append("Automatic file download blocked for safety.")
                sess.log("download_blocked", "Blocked automatic download.", status="blocked")

            page.on("download", _on_download)
            page.on("dialog", lambda d: d.dismiss())
            sess.context = ctx
            sess.page = page
            sess.log("session_started", f"Isolated browser started ({width}x{height}).")

        self._executor.submit(_create).result(timeout=25)
        with self._lock:
            self._sessions[session_id] = sess
        return sess.public_meta()

    def close_session(self, user_id: int, session_id: str) -> bool:
        with self._lock:
            sess = self._sessions.get(session_id)
            if not sess or sess.user_id != user_id:
                return False
        return self._close_internal(session_id)

    def close_user_sessions(self, user_id: int) -> int:
        with self._lock:
            sids = [sid for sid, s in self._sessions.items() if s.user_id == user_id]
        for sid in sids:
            self._close_internal(sid)
        return len(sids)

    def set_manual_control(self, user_id: int, session_id: str, enabled: bool) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        sess.manual_control = bool(enabled)
        sess.log("manual_control", "User took manual control." if enabled else "Returned control to Sarthi.")
        return sess.public_meta()

    def _snapshot_sync(self, sess: BrowserSession) -> dict[str, Any]:
        page = sess.page
        sess.current_url = page.url or "about:blank"
        try:
            sess.title = page.title() or ""
        except Exception:  # noqa: BLE001
            sess.title = ""

        elements: list[dict[str, Any]] = []
        text_excerpt = ""
        frame_urls: list[str] = []
        try:
            frame_urls = [f.url for f in page.frames if f.url]
        except Exception:  # noqa: BLE001
            pass

        try:
            data = page.evaluate(
                """() => {
                    const els = [];
                    const nodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"]');
                    let idx = 1;
                    for (const el of nodes) {
                        if (idx > 60) break;
                        const rect = el.getBoundingClientRect();
                        if (rect.width < 4 || rect.height < 4) continue;
                        const style = window.getComputedStyle(el);
                        if (style.visibility === 'hidden' || style.display === 'none') continue;
                        const tag = el.tagName.toLowerCase();
                        const type = (el.getAttribute('type') || '').toLowerCase();
                        const rawLabel = (
                            el.getAttribute('aria-label') ||
                            el.innerText ||
                            el.getAttribute('placeholder') ||
                            el.getAttribute('title') ||
                            el.getAttribute('name') ||
                            ''
                        ).replace(/\\s+/g, ' ').trim().slice(0, 80);
                        el.setAttribute('data-samajh-ref', String(idx));
                        els.push({
                            ref: idx,
                            tag,
                            type,
                            name: (el.getAttribute('name') || '').slice(0, 60),
                            label: rawLabel || `${tag} #${idx}`,
                            href: tag === 'a' ? (el.getAttribute('href') || '').slice(0, 200) : '',
                            required: el.hasAttribute('required'),
                            has_value: Boolean(el.value),
                            x: Math.round(rect.x + rect.width / 2),
                            y: Math.round(rect.y + rect.height / 2),
                        });
                        idx++;
                    }
                    const text = (document.body ? document.body.innerText : '').replace(/\\s+/g, ' ').trim().slice(0, 2500);
                    return { els, text };
                }"""
            )
            elements = data.get("els", [])
            text_excerpt = data.get("text", "")
        except Exception:  # noqa: BLE001
            pass

        # Annotate sensitive controls so both UI and agent enforce approval gates.
        for el in elements:
            el["sensitive_field"] = url_guard.detect_sensitive_field(el.get("label", ""), el.get("type", ""), el.get("name", ""))
            el["requires_approval"] = bool(url_guard.detect_sensitive_action(el.get("label", ""), el.get("type", ""), el.get("name", "")))
        sess.elements_cache = elements

        gates = url_guard.detect_page_gates(sess.current_url, text_excerpt, frame_urls)
        screenshot_b64 = ""
        try:
            shot = page.screenshot(type="jpeg", quality=70, full_page=False, timeout=8000)
            screenshot_b64 = base64.b64encode(shot).decode("ascii")
        except Exception:  # noqa: BLE001
            pass

        return {
            **sess.public_meta(),
            "elements": elements,
            "text_excerpt": text_excerpt,
            "gates": gates,
            "screenshot_jpeg_b64": screenshot_b64,
        }

    def snapshot(self, user_id: int, session_id: str) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        return self._executor.submit(self._snapshot_sync, sess).result(timeout=15)

    def navigate(self, user_id: int, session_id: str, url: str) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        safe_url, _ips = url_guard.validate_url(url, allow_http=self._allow_http, check_dns=True)

        def _nav() -> dict[str, Any]:
            sess.page.goto(safe_url, wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            # Re-verify final URL after redirects!
            final_url = sess.page.url or safe_url
            if final_url != "about:blank":
                try:
                    url_guard.validate_url(final_url, allow_http=self._allow_http, check_dns=True)
                except url_guard.UnsafeURLError as exc:
                    sess.page.goto("about:blank")
                    sess.log("redirect_blocked", str(exc), status="blocked")
                    raise BrowserSessionError(f"Blocked unsafe redirect: {exc}") from exc
            sess.log("navigate", f"Opened {final_url[:100]}")
            return self._snapshot_sync(sess)

        return self._executor.submit(_nav).result(timeout=30)

    def click(
        self,
        user_id: int,
        session_id: str,
        *,
        ref: int | None = None,
        x: float | None = None,
        y: float | None = None,
        user_confirmed: bool = False,
    ) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)

        if ref is not None:
            meta = next((e for e in sess.elements_cache if e.get("ref") == ref), None)
            if meta is None:
                raise BrowserSessionError("Element reference is stale. Refresh page snapshot and try again.")
            reason = url_guard.detect_sensitive_action(meta.get("label", ""), meta.get("type", ""), meta.get("name", ""))
            if reason and not user_confirmed:
                sess.log("approval_required", reason, status="paused")
                return {
                    "approval_required": True,
                    "reason": reason,
                    "element": meta,
                    "session": sess.public_meta(),
                }

        def _do_click() -> dict[str, Any]:
            if ref is not None:
                loc = sess.page.locator(f'[data-samajh-ref="{int(ref)}"]').first
                loc.click(timeout=ACTION_TIMEOUT_MS)
                sess.log("click", f"Clicked element #{ref}")
            elif x is not None and y is not None:
                cx = max(0, min(sess.viewport_width, float(x)))
                cy = max(0, min(sess.viewport_height, float(y)))
                sess.page.mouse.click(cx, cy)
                sess.log("click", f"Clicked at ({int(cx)}, {int(cy)})")
            else:
                raise BrowserSessionError("Provide either element ref or coordinates.")
            try:
                sess.page.wait_for_load_state("domcontentloaded", timeout=4000)
            except Exception:  # noqa: BLE001
                pass
            return self._snapshot_sync(sess)

        return self._executor.submit(_do_click).result(timeout=20)

    def fill(
        self,
        user_id: int,
        session_id: str,
        ref: int,
        value: str,
        *,
        user_confirmed: bool = False,
    ) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        meta = next((e for e in sess.elements_cache if e.get("ref") == ref), None)
        if meta is None:
            raise BrowserSessionError("Element reference is stale. Refresh page snapshot and try again.")
        sensitive = url_guard.detect_sensitive_field(meta.get("label", ""), meta.get("type", ""), meta.get("name", ""))
        if sensitive in ("password", "otp", "one-time", "one time password", "cvv", "cvc", "card number", "captcha") and not user_confirmed:
            reason = f"Filling sensitive field '{meta.get('label', '')}' ({sensitive}) requires manual user control or explicit confirmation."
            sess.log("approval_required", reason, status="paused")
            return {
                "approval_required": True,
                "reason": reason,
                "element": meta,
                "session": sess.public_meta(),
            }

        def _do_fill() -> dict[str, Any]:
            loc = sess.page.locator(f'[data-samajh-ref="{int(ref)}"]').first
            tag = (meta.get("tag") or "").lower()
            if tag == "select":
                loc.select_option(value, timeout=ACTION_TIMEOUT_MS)
            else:
                loc.fill(value, timeout=ACTION_TIMEOUT_MS)
            shown = "[REDACTED]" if sensitive else f"{len(value)} chars"
            sess.log("fill", f"Filled '{meta.get('label', '')[:40]}' ({shown}).")
            return self._snapshot_sync(sess)

        return self._executor.submit(_do_fill).result(timeout=20)

    def scroll(self, user_id: int, session_id: str, direction: str = "down", amount: int = 450) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        delta = max(100, min(1200, int(amount)))
        if direction == "up":
            delta = -delta

        def _do_scroll() -> dict[str, Any]:
            sess.page.mouse.wheel(0, delta)
            sess.log("scroll", f"Scrolled {'up' if delta < 0 else 'down'} {abs(delta)}px.")
            return self._snapshot_sync(sess)

        return self._executor.submit(_do_scroll).result(timeout=15)

    def history(self, user_id: int, session_id: str, action: str) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)

        def _do_hist() -> dict[str, Any]:
            if action == "back":
                sess.page.go_back(wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            elif action == "forward":
                sess.page.go_forward(wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            elif action == "reload":
                sess.page.reload(wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            else:
                raise BrowserSessionError("Invalid history action.")
            sess.log("history", f"Performed {action}.")
            return self._snapshot_sync(sess)

        return self._executor.submit(_do_hist).result(timeout=25)

    def upload_file_bytes(
        self,
        user_id: int,
        session_id: str,
        ref: int,
        file_bytes: bytes,
        safe_filename: str,
        *,
        user_confirmed: bool = False,
    ) -> dict[str, Any]:
        """Attach an explicitly user-approved Vault document to a file input."""
        if not user_confirmed:
            raise BrowserSessionError("Explicit user permission is required before uploading a Vault document.")
        sess = self._get_owned_session(user_id, session_id)
        meta = next((e for e in sess.elements_cache if e.get("ref") == ref), None)
        if not meta or meta.get("type") != "file":
            raise BrowserSessionError("Selected element is not a file upload input.")

        clean_name = os.path.basename(safe_filename or "document.pdf")
        clean_name = "".join(c for c in clean_name if c.isalnum() or c in "._-") or "document.pdf"

        def _do_upload() -> dict[str, Any]:
            with tempfile.TemporaryDirectory(prefix="samajh-up-") as tmpdir:
                tmp_path = os.path.join(tmpdir, clean_name)
                with open(tmp_path, "wb") as fh:
                    fh.write(file_bytes)
                loc = sess.page.locator(f'[data-samajh-ref="{int(ref)}"]').first
                loc.set_input_files(tmp_path, timeout=ACTION_TIMEOUT_MS)
            sess.log("upload", f"Attached approved Vault file '{clean_name}'.")
            return self._snapshot_sync(sess)

        return self._executor.submit(_do_upload).result(timeout=20)

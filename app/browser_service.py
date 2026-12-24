"""Isolated multi-tab Playwright browser session manager for Sarthi.

Security architecture:
- Each authenticated user gets an isolated Playwright BrowserContext (zero shared
  cookies, storage, or credentials across users).
- Resource caps: max 1 active session per user, max 3 global sessions, max 6 tabs
  per session, idle timeout 300s, hard TTL 900s, strict nav/action timeouts.
- Socket-level SSRF / DNS-rebinding protection via `app.ssrf_proxy.SSRFGuardProxy`
  (dials validated public IPs directly) PLUS `page.route("**/*", ...)` defense-in-depth,
  post-redirect URL validation, and popup interception.
- Every action requires/validates an explicit `tab_id` within the user's owned
  session and supports strict `expected_origin` pinning before writes.
- Hard non-overridable blocklist: passwords, OTP/MFA codes, CAPTCHAs, payment
  card/CVV inputs, ATM/UPI PINs, and e-sign inputs are ALWAYS refused even if
  `user_confirmed=True`.
- Safe downloads: strict extension/content-type allowlist, 10 MB size limit,
  per-session ephemeral temp dir wiped automatically on close/expiry/kill switch.
- Uploads only accept explicitly user-approved bytes into a file input via an
  ephemeral temp directory removed immediately after `set_input_files()`.
- Never stores, logs, or echoes plaintext form values entered into pages.
- Honest degradation: if Playwright/Chromium is unavailable, `browser_status()`
  reports unavailable clearly instead of simulating a browser.
"""
from __future__ import annotations

import base64
import hashlib
import os
import shutil
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any

from . import doc_intel, ssrf_proxy, url_guard

MAX_GLOBAL_SESSIONS = 3
MAX_SESSIONS_PER_USER = 1
MAX_TABS_PER_SESSION = 6
MAX_DOWNLOADS_PER_SESSION = 10
MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024
DOWNLOAD_TIMEOUT_S = 15
IDLE_TIMEOUT_SECONDS = 300
HARD_TTL_SECONDS = 900
NAV_TIMEOUT_MS = 20_000
ACTION_TIMEOUT_MS = 10_000

ALLOWED_DOWNLOAD_EXTS = {".pdf", ".jpg", ".jpeg", ".png", ".webp", ".txt", ".csv"}
BLOCKED_DOWNLOAD_EXTS = {
    ".exe", ".msi", ".bat", ".cmd", ".ps1", ".sh", ".scr", ".dll",
    ".js", ".mjs", ".vbs", ".hta", ".jar", ".html", ".htm", ".svg", ".php",
}


class BrowserUnavailableError(RuntimeError):
    """Raised when Playwright or Chromium is not available on this host."""


class BrowserSessionError(RuntimeError):
    """Raised for invalid session/tab state, limits, origin mismatch, or ownership violations."""


class OriginMismatchError(BrowserSessionError):
    """Raised when a tab's live origin no longer matches the approved expected_origin."""


@dataclass
class BrowserTab:
    tab_id: str
    page: Any
    created_at: float
    current_url: str = "about:blank"
    title: str = ""
    elements_cache: list[dict[str, Any]] = field(default_factory=list)
    form_fields_cache: list[dict[str, Any]] = field(default_factory=list)
    page_context_cache: dict[str, Any] = field(default_factory=dict)
    cache_signature: str = ""
    last_inspected_at: float = 0.0
    blocked_events: list[str] = field(default_factory=list)
    loading: bool = False
    last_error: str = ""

    def public_meta(self, active_tab_id: str) -> dict[str, Any]:
        trust = url_guard.classify_website(self.current_url)
        return {
            "tab_id": self.tab_id,
            "active": self.tab_id == active_tab_id,
            "url": self.current_url,
            "origin": trust["origin"],
            "title": self.title,
            "is_https": trust["is_https"],
            "is_gov_domain": trust["is_gov_domain"],
            "trust": trust,
            "loading": self.loading,
            "last_error": self.last_error,
            "element_count": len(self.elements_cache),
            "form_field_count": len(self.form_fields_cache),
            "blocked_count": len(self.blocked_events),
        }


@dataclass
class BrowserSession:
    session_id: str
    user_id: int
    created_at: float
    last_active: float
    viewport_width: int = 1280
    viewport_height: int = 800
    manual_control: bool = False
    active_tab_id: str = ""
    tabs: dict[str, BrowserTab] = field(default_factory=dict)
    downloads: dict[str, dict[str, Any]] = field(default_factory=dict)
    blocked_events: list[str] = field(default_factory=list)
    action_log: list[dict[str, Any]] = field(default_factory=list)
    nav_history: list[dict[str, str]] = field(default_factory=list)
    temp_dir: str = ""
    last_op_ms: float = 0.0
    # Playwright objects owned exclusively by the dedicated browser worker thread.
    context: Any = None
    killed: bool = False

    def log(self, action: str, detail: str, status: str = "ok", tab_id: str = "") -> None:
        self.action_log.append({
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "action": action,
            "tab_id": tab_id,
            "detail": detail[:240],
            "status": status,
        })
        if len(self.action_log) > 100:
            self.action_log = self.action_log[-100:]

    def record_nav(self, tab_id: str, url: str, title: str = "") -> None:
        if not url or url == "about:blank":
            return
        if self.nav_history and self.nav_history[-1].get("tab_id") == tab_id and self.nav_history[-1].get("url") == url:
            return
        self.nav_history.append({
            "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "tab_id": tab_id,
            "url": url[:400],
            "title": (title or "")[:120],
        })
        if len(self.nav_history) > 40:
            self.nav_history = self.nav_history[-40:]

    def public_meta(self, tab: BrowserTab | None = None) -> dict[str, Any]:
        target = tab or self.tabs.get(self.active_tab_id)
        cur_url = target.current_url if target else "about:blank"
        trust = url_guard.classify_website(cur_url)
        return {
            "session_id": self.session_id,
            "active_tab_id": self.active_tab_id,
            "tab_id": target.tab_id if target else "",
            "tabs": [t.public_meta(self.active_tab_id) for t in self.tabs.values()],
            "current_url": cur_url,
            "origin": trust["origin"],
            "title": target.title if target else "",
            "is_https": trust["is_https"],
            "is_gov_domain": trust["is_gov_domain"],
            "trust": trust,
            "manual_control": self.manual_control,
            "viewport": {"width": self.viewport_width, "height": self.viewport_height},
            "last_op_ms": round(self.last_op_ms, 1),
            "created_at": int(self.created_at),
            "last_active": int(self.last_active),
            "ttl_remaining_seconds": max(0, int(HARD_TTL_SECONDS - (time.time() - self.created_at))),
            "action_log": list(self.action_log[-30:]),
            "blocked_events": list(self.blocked_events[-15:]),
            "nav_history": list(self.nav_history[-20:]),
            "downloads": [
                {
                    "download_id": d["download_id"],
                    "filename": d["filename"],
                    "size_bytes": d["size_bytes"],
                    "origin": d["origin"],
                    "saved_at": d["saved_at"],
                }
                for d in self.downloads.values()
            ],
        }


def _check_playwright_installed() -> tuple[bool, str]:
    try:
        import playwright.sync_api  # noqa: F401
    except ImportError:
        return False, "Playwright Python package is not installed on this server."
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
    except OSError as exc:
        return False, f"Could not inspect browser binary path: {exc}"
    return True, "Playwright browser automation is available."


def _sanitize_download_name(raw_name: str) -> tuple[str, str]:
    base = os.path.basename(raw_name or "download.bin")
    cleaned = "".join(c for c in base if c.isalnum() or c in "._- ") or "download"
    cleaned = cleaned.strip().replace("..", "_")[:90] or "download"
    _, ext = os.path.splitext(cleaned.lower())
    return cleaned, ext


_FAST_SIG_JS = """() => {
    const n = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="radio"], [role="checkbox"]').length;
    const f = document.querySelectorAll('input, select, textarea').length;
    const txt = document.body ? String(document.body.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 180) : '';
    return `${location.href}|${n}|${f}|${txt}`;
}"""

_RICH_INSPECT_JS = """() => {
    const clean = (s, n = 160) => String(s || '').replace(/\\s+/g, ' ').trim().slice(0, n);
    const getLabelledBy = (el) => {
        const ids = (el.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean);
        return ids.map((id) => {
            const node = document.getElementById(id);
            return node ? clean(node.innerText || node.textContent, 120) : '';
        }).filter(Boolean).join(' ');
    };
    const getDescribedBy = (el) => {
        const ids = (el.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean);
        return ids.map((id) => {
            const node = document.getElementById(id);
            return node ? clean(node.innerText || node.textContent, 160) : '';
        }).filter(Boolean).join(' ');
    };
    const getLabelText = (el) => {
        if (el.id) {
            try {
                const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
                if (lbl) {
                    const clone = lbl.cloneNode(true);
                    clone.querySelectorAll('input,select,textarea,button').forEach((n) => n.remove());
                    const txt = clean(clone.innerText || clone.textContent, 140);
                    if (txt) return txt;
                }
            } catch {}
        }
        const wrap = el.closest('label');
        if (wrap) {
            const clone = wrap.cloneNode(true);
            clone.querySelectorAll('input,select,textarea,button').forEach((n) => n.remove());
            const txt = clean(clone.innerText || clone.textContent, 140);
            if (txt) return txt;
        }
        const lby = getLabelledBy(el);
        if (lby) return lby;
        const aria = clean(el.getAttribute('aria-label'), 140);
        if (aria) return aria;
        if (['a', 'button'].includes(el.tagName.toLowerCase()) || el.getAttribute('role') === 'button') {
            return clean(el.innerText || el.value || el.getAttribute('title'), 100);
        }
        return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || el.id, 120);
    };
    const getSectionHeading = (el) => {
        const fs = el.closest('fieldset');
        if (fs) {
            const leg = fs.querySelector('legend');
            if (leg) return clean(leg.innerText || leg.textContent, 100);
        }
        let cur = el.closest('section, .section, .form-section, form, div');
        let hops = 0;
        while (cur && hops < 5) {
            let prev = cur.previousElementSibling;
            let sHops = 0;
            while (prev && sHops < 4) {
                if (/^H[1-4]$/.test(prev.tagName) || (prev.className && String(prev.className).includes('sec-title'))) {
                    const txt = clean(prev.innerText || prev.textContent, 100);
                    if (txt) return txt;
                }
                prev = prev.previousElementSibling;
                sHops++;
            }
            cur = cur.parentElement;
            hops++;
        }
        return '';
    };
    const getNearbyHint = (el) => {
        const desc = getDescribedBy(el);
        if (desc) return desc;
        const holder = el.closest('.field, .form-group, .form-row, label') || el.parentElement;
        if (!holder) return '';
        const hintEl = holder.querySelector('small, .hint, .help, .form-text, .helper');
        if (hintEl && hintEl !== el) return clean(hintEl.innerText || hintEl.textContent, 160);
        return '';
    };

    const allNodes = document.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="radio"], [role="checkbox"]');
    const elements = [];
    const formFields = [];
    let hasPasswordInput = false;
    let idx = 1;
    const forms = Array.from(document.querySelectorAll('form'));

    for (const el of allNodes) {
        if (idx > 150) break;
        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const style = window.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity || 1) === 0) continue;

        const tag = el.tagName.toLowerCase();
        const type = tag === 'select' ? 'select' : (tag === 'textarea' ? 'textarea' : (el.getAttribute('type') || (tag === 'button' ? 'button' : 'text')).toLowerCase());
        if (type === 'hidden') continue;
        if (type === 'password') hasPasswordInput = true;

        const rawLabel = getLabelText(el) || `${tag} #${idx}`;
        const sectionHeading = getSectionHeading(el);
        const nearbyText = getNearbyHint(el);
        const nameAttr = clean(el.getAttribute('name'), 80);
        const idAttr = clean(el.id, 80);
        const placeholder = clean(el.getAttribute('placeholder'), 120);
        const ariaLabel = clean(el.getAttribute('aria-label'), 120);
        const autocomplete = clean(el.getAttribute('autocomplete'), 60);
        const formIndex = el.form ? forms.indexOf(el.form) : -1;

        el.setAttribute('data-samajh-ref', String(idx));

        let options = [];
        if (tag === 'select') {
            options = Array.from(el.options || []).slice(0, 60).map((opt) => ({
                value: clean(opt.value, 80),
                text: clean(opt.text, 100),
                selected: Boolean(opt.selected),
            }));
        }

        const isCheckable = type === 'checkbox' || type === 'radio';
        const hasValue = isCheckable ? Boolean(el.checked) : Boolean(el.value && String(el.value).trim());
        const item = {
            ref: idx,
            tag,
            type,
            id: idAttr,
            name: nameAttr,
            label: rawLabel,
            aria_label: ariaLabel,
            placeholder,
            title: clean(el.getAttribute('title'), 100),
            nearby_text: nearbyText,
            section_heading: sectionHeading,
            autocomplete,
            inputmode: clean(el.getAttribute('inputmode'), 30),
            form_index: formIndex,
            option_value: isCheckable ? clean(el.value, 80) : '',
            options,
            href: tag === 'a' ? clean(el.getAttribute('href'), 240) : '',
            required: el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
            disabled: Boolean(el.disabled),
            readonly: Boolean(el.readOnly),
            pattern: clean(el.getAttribute('pattern'), 100),
            minlength: el.getAttribute('minlength') || '',
            maxlength: el.getAttribute('maxlength') || '',
            min: el.getAttribute('min') || '',
            max: el.getAttribute('max') || '',
            has_value: hasValue,
            x: Math.round(rect.x + rect.width / 2),
            y: Math.round(rect.y + rect.height / 2),
        };
        elements.push(item);
        if (tag === 'input' || tag === 'select' || tag === 'textarea') {
            if (!['submit', 'button', 'reset', 'image'].includes(type)) {
                formFields.push(item);
            }
        }
        idx++;
    }

    const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
        .map((h) => clean(h.innerText, 120))
        .filter(Boolean)
        .slice(0, 12);
    const listItems = Array.from(document.querySelectorAll('li'))
        .map((li) => clean(li.innerText, 180))
        .filter((t) => t.length >= 6)
        .slice(0, 25);
    const bodyText = clean(document.body ? document.body.innerText : '', 4000);
    const metaDesc = clean((document.querySelector('meta[name="description"]') || {}).content || '', 240);
    const sig = `${location.href}|${allNodes.length}|${document.querySelectorAll('input, select, textarea').length}|${bodyText.slice(0, 180)}`;

    return {
        elements,
        formFields,
        hasPasswordInput,
        headings,
        listItems,
        text: bodyText,
        metaDesc,
        sig,
        formCount: forms.length,
    };
}"""


class BrowserManager:
    """Thread-safe multi-tab controller executing Playwright on one dedicated worker thread."""

    def __init__(
        self,
        *,
        allow_http_for_tests: bool = False,
        allow_loopback_ports: set[int] | None = None,
    ):
        self._lock = threading.RLock()
        self._sessions: dict[str, BrowserSession] = {}
        self._internal_new_page = threading.local()
        self._allow_http = bool(allow_http_for_tests)
        self._allow_loopback_ports = set(allow_loopback_ports or ())
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="samajh-pw")
        self._pw = None
        self._browser = None
        self._proxy: ssrf_proxy.SSRFGuardProxy | None = None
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
                    "max_tabs_per_session": MAX_TABS_PER_SESSION,
                    "idle_timeout_seconds": IDLE_TIMEOUT_SECONDS,
                    "hard_ttl_seconds": HARD_TTL_SECONDS,
                    "max_download_mb": MAX_DOWNLOAD_BYTES // (1024 * 1024),
                },
                "ssrf_proxy": self._proxy is not None and self._proxy.port > 0,
            }
            self._status_cache = (now, base)
        with self._lock:
            base["active_sessions"] = len(self._sessions)
            base["active_tabs"] = sum(len(s.tabs) for s in self._sessions.values())
        return base

    def _ensure_proxy_started(self) -> str:
        if self._proxy is None:
            self._proxy = ssrf_proxy.SSRFGuardProxy(
                allow_http=self._allow_http,
                allow_loopback_ports=self._allow_loopback_ports,
            )
        return self._proxy.start()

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

        proxy_url = self._ensure_proxy_started()
        if self._pw is None:
            self._pw = sync_playwright().start()

        launch_kwargs: dict[str, Any] = {
            "headless": True,
            "proxy": {"server": proxy_url},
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
                # Force even localhost/loopback traffic through our SSRF-validating proxy.
                "--proxy-bypass-list=<-loopback>",
            ],
        }
        try:
            self._browser = self._pw.chromium.launch(**launch_kwargs)
        except Exception:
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

    def shutdown(self) -> None:
        """Close all sessions, browser process, and SSRF proxy cleanly."""
        with self._lock:
            sids = list(self._sessions.keys())
        for sid in sids:
            self._close_internal(sid)

        def _stop_pw() -> None:
            try:
                if self._browser is not None:
                    self._browser.close()
            except Exception:  # noqa: BLE001
                pass
            self._browser = None
            try:
                if self._pw is not None:
                    self._pw.stop()
            except Exception:  # noqa: BLE001
                pass
            self._pw = None

        try:
            self._executor.submit(_stop_pw).result(timeout=8)
        except Exception:  # noqa: BLE001
            pass
        if self._proxy is not None:
            self._proxy.stop()
            self._proxy = None

    def _reap_expired(self) -> None:
        now = time.time()
        expired_ids: list[str] = []
        with self._lock:
            for sid, sess in self._sessions.items():
                if sess.killed or (now - sess.last_active > IDLE_TIMEOUT_SECONDS) or (now - sess.created_at > HARD_TTL_SECONDS):
                    expired_ids.append(sid)
        for sid in expired_ids:
            self._close_internal(sid)

    def _get_owned_session(self, user_id: int, session_id: str) -> BrowserSession:
        self._reap_expired()
        with self._lock:
            sess = self._sessions.get(session_id)
            if not sess or sess.user_id != user_id or sess.killed:
                raise BrowserSessionError("Browser session not found or expired.")
            sess.last_active = time.time()
            return sess

    def _get_tab(self, sess: BrowserSession, tab_id: str | None) -> BrowserTab:
        target_id = tab_id if tab_id is not None else sess.active_tab_id
        tab = sess.tabs.get(target_id)
        if not tab:
            raise BrowserSessionError(f"Tab '{target_id}' not found in this browser session.")
        return tab

    def _validate_url(self, url: str) -> tuple[str, list[str]]:
        return url_guard.validate_url(
            url,
            allow_http=self._allow_http,
            check_dns=True,
            allow_loopback_ports=self._allow_loopback_ports,
        )

    def _check_origin_pin(self, tab: BrowserTab, expected_origin: str | None) -> None:
        if not expected_origin:
            return
        exp = url_guard.extract_origin(expected_origin)
        live = url_guard.extract_origin(tab.page.url or tab.current_url)
        if not exp or live != exp:
            raise OriginMismatchError(
                f"Origin changed or mismatched (expected {exp or expected_origin}, live {live or 'unknown'}). Action aborted."
            )

    def _attach_page_guards(self, sess: BrowserSession, tab: BrowserTab) -> None:
        page = tab.page
        page.set_default_navigation_timeout(NAV_TIMEOUT_MS)
        page.set_default_timeout(ACTION_TIMEOUT_MS)

        def _route_guard(route: Any) -> None:
            req_url = route.request.url
            if req_url.startswith("about:blank"):
                route.continue_()
                return
            if req_url.startswith(("data:", "blob:")):
                if route.request.resource_type in ("image", "font", "stylesheet"):
                    route.continue_()
                else:
                    route.abort("blockedbyclient")
                return
            try:
                self._validate_url(req_url)
                route.continue_()
            except url_guard.UnsafeURLError as exc:
                msg = f"Blocked request to {url_guard.extract_origin(req_url) or req_url[:60]}: {exc}"
                tab.blocked_events.append(msg)
                sess.blocked_events.append(msg)
                sess.log("blocked", str(exc), status="blocked", tab_id=tab.tab_id)
                route.abort("blockedbyclient")

        def _on_download(dl: Any) -> None:
            origin = url_guard.extract_origin(tab.page.url or "")
            raw_name = getattr(dl, "suggested_filename", "download")
            safe_name, ext = _sanitize_download_name(raw_name)
            if ext in BLOCKED_DOWNLOAD_EXTS or (ext and ext not in ALLOWED_DOWNLOAD_EXTS):
                try:
                    dl.cancel()
                except Exception:  # noqa: BLE001
                    pass
                msg = f"Blocked unsafe download type ({ext or 'unknown'})."
                sess.blocked_events.append(msg)
                sess.log("download_blocked", msg, status="blocked", tab_id=tab.tab_id)
                return
            if len(sess.downloads) >= MAX_DOWNLOADS_PER_SESSION:
                try:
                    dl.cancel()
                except Exception:  # noqa: BLE001
                    pass
                sess.log("download_blocked", "Download limit reached for this session.", status="blocked", tab_id=tab.tab_id)
                return
            dl_id = uuid.uuid4().hex[:12]
            dest = os.path.join(sess.temp_dir, f"{dl_id}_{safe_name}")
            try:
                dl.save_as(dest)
                size = os.path.getsize(dest)
                if size > MAX_DOWNLOAD_BYTES:
                    os.remove(dest)
                    sess.log("download_blocked", "Download exceeded 10 MB limit and was deleted.", status="blocked", tab_id=tab.tab_id)
                    return
                sess.downloads[dl_id] = {
                    "download_id": dl_id,
                    "filename": safe_name,
                    "path": dest,
                    "size_bytes": size,
                    "origin": origin,
                    "saved_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                }
                sess.log("download_saved", f"Saved '{safe_name}' ({size} bytes) to isolated session temp.", tab_id=tab.tab_id)
            except Exception:  # noqa: BLE001
                try:
                    if os.path.exists(dest):
                        os.remove(dest)
                except OSError:
                    pass
                sess.log("download_failed", "Download failed or timed out.", status="error", tab_id=tab.tab_id)

        def _on_dialog(dialog: Any) -> None:
            try:
                dialog.dismiss()
            except Exception:  # noqa: BLE001
                pass

        page.route("**/*", _route_guard)
        page.on("download", _on_download)
        page.on("dialog", _on_dialog)

    def _register_new_tab_sync(self, sess: BrowserSession, page: Any, *, activate: bool = True) -> BrowserTab:
        tab_id = f"tab_{uuid.uuid4().hex[:8]}"
        tab = BrowserTab(tab_id=tab_id, page=page, created_at=time.time())
        self._attach_page_guards(sess, tab)
        sess.tabs[tab_id] = tab
        if activate or not sess.active_tab_id:
            sess.active_tab_id = tab_id
        return tab

    def _close_internal(self, session_id: str) -> bool:
        with self._lock:
            sess = self._sessions.pop(session_id, None)
        if not sess:
            return False
        sess.killed = True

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
        if sess.temp_dir and os.path.isdir(sess.temp_dir):
            shutil.rmtree(sess.temp_dir, ignore_errors=True)
        return True

    def create_session(self, user_id: int, mobile: bool = False) -> dict[str, Any]:
        self._reap_expired()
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
        temp_dir = tempfile.mkdtemp(prefix="samajh-br-")
        sess = BrowserSession(
            session_id=session_id,
            user_id=user_id,
            created_at=now,
            last_active=now,
            viewport_width=width,
            viewport_height=height,
            temp_dir=temp_dir,
        )

        def _create() -> dict[str, Any]:
            browser = self._ensure_browser_sync()
            ctx = browser.new_context(
                viewport={"width": width, "height": height},
                accept_downloads=True,
                ignore_https_errors=False,
                permissions=[],
                java_script_enabled=True,
                user_agent=(
                    "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36 SamajhAssistant/2.0"
                    if mobile
                    else "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 SamajhAssistant/2.0"
                ),
            )
            sess.context = ctx

            def _on_popup(popup_page: Any) -> None:
                if getattr(self._internal_new_page, "active", False):
                    return
                if any(t.page is popup_page for t in sess.tabs.values()):
                    return
                if len(sess.tabs) >= MAX_TABS_PER_SESSION:
                    try:
                        popup_page.close()
                    except Exception:  # noqa: BLE001
                        pass
                    sess.log("popup_blocked", "Blocked popup because max tab limit was reached.", status="blocked")
                    return
                try:
                    p_url = popup_page.url or "about:blank"
                    if p_url != "about:blank":
                        self._validate_url(p_url)
                except url_guard.UnsafeURLError as exc:
                    try:
                        popup_page.close()
                    except Exception:  # noqa: BLE001
                        pass
                    sess.blocked_events.append(f"Blocked unsafe popup: {exc}")
                    sess.log("popup_blocked", str(exc), status="blocked")
                    return
                new_tab = self._register_new_tab_sync(sess, popup_page, activate=True)
                new_tab.current_url = popup_page.url or "about:blank"
                sess.log("popup_opened", "Popup opened in guarded tab.", tab_id=new_tab.tab_id)

            ctx.on("page", _on_popup)
            self._internal_new_page.active = True
            try:
                first_page = ctx.new_page()
            finally:
                self._internal_new_page.active = False
            self._register_new_tab_sync(sess, first_page, activate=True)
            sess.log("session_started", f"Isolated multi-tab browser started ({width}x{height}).", tab_id=sess.active_tab_id)
            return sess.public_meta()

        try:
            meta = self._executor.submit(_create).result(timeout=25)
        except Exception:
            shutil.rmtree(temp_dir, ignore_errors=True)
            raise
        with self._lock:
            self._sessions[session_id] = sess
        return meta

    def close_session(self, user_id: int, session_id: str) -> bool:
        with self._lock:
            sess = self._sessions.get(session_id)
            if not sess or sess.user_id != user_id:
                return False
        return self._close_internal(session_id)

    def kill_session(self, user_id: int, session_id: str) -> bool:
        """Immediate kill switch: terminate context and wipe temp files."""
        return self.close_session(user_id, session_id)

    def close_user_sessions(self, user_id: int) -> int:
        with self._lock:
            sids = [sid for sid, s in self._sessions.items() if s.user_id == user_id]
        for sid in sids:
            self._close_internal(sid)
        return len(sids)

    def set_manual_control(self, user_id: int, session_id: str, enabled: bool) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        sess.manual_control = bool(enabled)
        sess.log(
            "manual_control",
            "User took manual control." if enabled else "Returned control to Sarthi.",
            tab_id=sess.active_tab_id,
        )
        return sess.public_meta()

    # ---------------------------------------------------------------- multi-tab controls

    def list_tabs(self, user_id: int, session_id: str) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        return {
            "session_id": sess.session_id,
            "active_tab_id": sess.active_tab_id,
            "tabs": [t.public_meta(sess.active_tab_id) for t in sess.tabs.values()],
        }

    def create_tab(self, user_id: int, session_id: str, url: str | None = None, *, activate: bool = True) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        if len(sess.tabs) >= MAX_TABS_PER_SESSION:
            raise BrowserSessionError(f"Maximum of {MAX_TABS_PER_SESSION} open tabs reached. Close an unused tab first.")
        safe_url = ""
        if url:
            safe_url, _ = self._validate_url(url)

        def _do_create() -> dict[str, Any]:
            self._internal_new_page.active = True
            try:
                page = sess.context.new_page()
            finally:
                self._internal_new_page.active = False
            tab = self._register_new_tab_sync(sess, page, activate=activate)
            sess.log("tab_created", f"Created tab {tab.tab_id}.", tab_id=tab.tab_id)
            if safe_url:
                return self._navigate_tab_sync(sess, tab, safe_url)
            return self._snapshot_sync(sess, tab)

        return self._executor.submit(_do_create).result(timeout=30)

    def switch_tab(self, user_id: int, session_id: str, tab_id: str) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        def _do_switch() -> dict[str, Any]:
            sess.active_tab_id = tab.tab_id
            try:
                tab.page.bring_to_front()
            except Exception:  # noqa: BLE001
                pass
            sess.log("tab_switched", f"Switched to {tab.tab_id}.", tab_id=tab.tab_id)
            return self._snapshot_sync(sess, tab, force_inspect=False)

        return self._executor.submit(_do_switch).result(timeout=15)

    def close_tab(self, user_id: int, session_id: str, tab_id: str) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        def _do_close() -> dict[str, Any]:
            try:
                tab.page.close()
            except Exception:  # noqa: BLE001
                pass
            sess.tabs.pop(tab_id, None)
            if not sess.tabs:
                self._internal_new_page.active = True
                try:
                    fresh = sess.context.new_page()
                finally:
                    self._internal_new_page.active = False
                new_tab = self._register_new_tab_sync(sess, fresh, activate=True)
                sess.log("tab_closed", f"Closed {tab_id}; opened fresh blank tab.", tab_id=new_tab.tab_id)
                return self._snapshot_sync(sess, new_tab)
            if sess.active_tab_id == tab_id:
                sess.active_tab_id = next(iter(sess.tabs.keys()))
            sess.log("tab_closed", f"Closed {tab_id}.", tab_id=sess.active_tab_id)
            return self._snapshot_sync(sess, sess.tabs[sess.active_tab_id])

        return self._executor.submit(_do_close).result(timeout=15)

    # ---------------------------------------------------------------- inspection & snapshot

    def _inspect_tab_sync(self, sess: BrowserSession, tab: BrowserTab, *, force: bool = False) -> dict[str, Any]:
        page = tab.page
        tab.current_url = page.url or "about:blank"
        try:
            tab.title = page.title() or ""
        except Exception:  # noqa: BLE001
            tab.title = ""

        frame_urls: list[str] = []
        try:
            frame_urls = [f.url for f in page.frames if f.url]
        except Exception:  # noqa: BLE001
            pass

        # Fast DOM-signature check avoids walking/computing styles across 150 nodes on unchanged tabs.
        if not force and tab.cache_signature and tab.page_context_cache:
            try:
                fast_raw = page.evaluate(_FAST_SIG_JS)
                fast_sig = hashlib.sha256(str(fast_raw or "").encode("utf-8", "replace")).hexdigest()[:16]
                if fast_sig == tab.cache_signature:
                    return {
                        "elements": tab.elements_cache,
                        "form_fields": tab.form_fields_cache,
                        "page_context": tab.page_context_cache,
                        "gates": tab.page_context_cache.get("gates", []),
                        "injection_warnings": tab.page_context_cache.get("injection_warnings", []),
                        "sensitive_page": bool(tab.page_context_cache.get("sensitive_page")),
                        "cached": True,
                    }
            except Exception:  # noqa: BLE001
                pass

        try:
            data = page.evaluate(_RICH_INSPECT_JS)
        except Exception as exc:  # noqa: BLE001
            tab.last_error = str(exc)[:140]
            return {
                "elements": [],
                "form_fields": [],
                "page_context": {"headings": [], "list_items": [], "text_excerpt": "", "has_password_input": False},
                "gates": [],
                "injection_warnings": [],
                "sensitive_page": False,
            }

        sig = hashlib.sha256(str(data.get("sig") or "").encode("utf-8", "replace")).hexdigest()[:16]
        if not force and sig == tab.cache_signature and tab.page_context_cache:
            return {
                "elements": tab.elements_cache,
                "form_fields": tab.form_fields_cache,
                "page_context": tab.page_context_cache,
                "gates": tab.page_context_cache.get("gates", []),
                "injection_warnings": tab.page_context_cache.get("injection_warnings", []),
                "sensitive_page": bool(tab.page_context_cache.get("sensitive_page")),
                "cached": True,
            }

        elements = data.get("elements", [])
        form_fields = data.get("formFields", [])
        for el in elements:
            hb = url_guard.is_hard_blocked_field(
                el.get("label", ""),
                el.get("type", ""),
                el.get("name", ""),
                el.get("autocomplete", ""),
                el.get("id", ""),
            )
            sens = url_guard.detect_sensitive_field(
                el.get("label", ""),
                el.get("type", ""),
                el.get("name", ""),
                el.get("autocomplete", ""),
                el.get("id", ""),
            )
            el["hard_blocked"] = bool(hb)
            el["hard_block_reason"] = hb or ""
            el["sensitive_field"] = sens
            el["requires_approval"] = bool(
                hb or url_guard.detect_sensitive_action(el.get("label", ""), el.get("type", ""), el.get("name", ""))
            )
            el["tab_id"] = tab.tab_id

        # Keep form_fields synced with annotated flags.
        ref_map = {e["ref"]: e for e in elements}
        annotated_fields = [ref_map.get(f["ref"], f) for f in form_fields]

        text_excerpt = data.get("text", "")
        gates = url_guard.detect_page_gates(tab.current_url, text_excerpt, frame_urls)
        injection_warnings = doc_intel.scan_prompt_injection(text_excerpt)
        sensitive_page = bool(data.get("hasPasswordInput")) or any(
            g["kind"] in ("payment", "otp") for g in gates
        )

        page_ctx = {
            "url": tab.current_url,
            "origin": url_guard.extract_origin(tab.current_url),
            "title": tab.title,
            "meta_description": data.get("metaDesc", ""),
            "headings": data.get("headings", []),
            "list_items": data.get("listItems", []),
            "text_excerpt": text_excerpt[:3500],
            "form_count": data.get("formCount", 0),
            "has_password_input": bool(data.get("hasPasswordInput")),
            "gates": gates,
            "injection_warnings": injection_warnings,
            "sensitive_page": sensitive_page,
            "trust": url_guard.classify_website(tab.current_url),
            "inspected_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        }

        tab.elements_cache = elements
        tab.form_fields_cache = annotated_fields
        tab.page_context_cache = page_ctx
        tab.cache_signature = sig
        tab.last_inspected_at = time.time()
        tab.last_error = ""
        return {
            "elements": elements,
            "form_fields": annotated_fields,
            "page_context": page_ctx,
            "gates": gates,
            "injection_warnings": injection_warnings,
            "sensitive_page": sensitive_page,
            "cached": False,
        }

    def _snapshot_sync(
        self,
        sess: BrowserSession,
        tab: BrowserTab,
        *,
        include_screenshot: bool = True,
        force_inspect: bool = True,
        skip_inspect: bool = False,
    ) -> dict[str, Any]:
        t0 = time.perf_counter()
        if skip_inspect and tab.page_context_cache:
            insp = {
                "elements": tab.elements_cache,
                "form_fields": tab.form_fields_cache,
                "page_context": tab.page_context_cache,
                "gates": tab.page_context_cache.get("gates", []),
                "injection_warnings": tab.page_context_cache.get("injection_warnings", []),
                "sensitive_page": bool(tab.page_context_cache.get("sensitive_page")),
                "cached": True,
            }
        else:
            insp = self._inspect_tab_sync(sess, tab, force=force_inspect)
        screenshot_b64 = ""
        if include_screenshot:
            try:
                shot = tab.page.screenshot(type="jpeg", quality=58, full_page=False, animations="disabled", timeout=8000)
                screenshot_b64 = base64.b64encode(shot).decode("ascii")
            except Exception:  # noqa: BLE001
                screenshot_b64 = ""
        sess.last_op_ms = (time.perf_counter() - t0) * 1000
        return {
            **sess.public_meta(tab),
            "elements": insp["elements"],
            "form_fields": insp["form_fields"],
            "page_context": insp["page_context"],
            "text_excerpt": insp["page_context"].get("text_excerpt", "")[:2500],
            "gates": insp["gates"],
            "injection_warnings": insp["injection_warnings"],
            "sensitive_page": insp["sensitive_page"],
            "screenshot_jpeg_b64": screenshot_b64,
        }

    def snapshot(self, user_id: int, session_id: str, tab_id: str | None = None, *, include_screenshot: bool = True) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)
        return self._executor.submit(self._snapshot_sync, sess, tab, include_screenshot=include_screenshot).result(timeout=15)

    def inspect_form(self, user_id: int, session_id: str, tab_id: str | None = None, *, force: bool = True) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        def _do() -> dict[str, Any]:
            insp = self._inspect_tab_sync(sess, tab, force=force)
            sess.log("inspect_form", f"Inspected {len(insp['form_fields'])} form field(s).", tab_id=tab.tab_id)
            return {
                "tab_id": tab.tab_id,
                "url": tab.current_url,
                "origin": url_guard.extract_origin(tab.current_url),
                "title": tab.title,
                "trust": url_guard.classify_website(tab.current_url),
                **insp,
            }

        return self._executor.submit(_do).result(timeout=15)

    # ---------------------------------------------------------------- navigation & actions

    def _navigate_tab_sync(self, sess: BrowserSession, tab: BrowserTab, safe_url: str) -> dict[str, Any]:
        tab.loading = True
        tab.last_error = ""
        tab.cache_signature = ""
        try:
            tab.page.goto(safe_url, wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            final_url = tab.page.url or safe_url
            if final_url != "about:blank":
                try:
                    self._validate_url(final_url)
                except url_guard.UnsafeURLError as exc:
                    tab.page.goto("about:blank")
                    tab.current_url = "about:blank"
                    sess.blocked_events.append(f"Blocked unsafe redirect: {exc}")
                    sess.log("redirect_blocked", str(exc), status="blocked", tab_id=tab.tab_id)
                    raise BrowserSessionError(f"Blocked unsafe redirect: {exc}") from exc
            tab.current_url = final_url
            try:
                tab.title = tab.page.title() or ""
            except Exception:  # noqa: BLE001
                tab.title = ""
            sess.record_nav(tab.tab_id, final_url, tab.title)
            sess.log("navigate", f"Opened {url_guard.extract_origin(final_url) or final_url[:80]}", tab_id=tab.tab_id)
            return self._snapshot_sync(sess, tab, force_inspect=True)
        except BrowserSessionError:
            raise
        except Exception as exc:
            tab.last_error = str(exc)[:180]
            sess.log("navigate_error", f"Navigation failed: {str(exc)[:120]}", status="error", tab_id=tab.tab_id)
            raise BrowserSessionError(f"Could not open website: {str(exc)[:140]}") from exc
        finally:
            tab.loading = False

    def navigate(self, user_id: int, session_id: str, url: str, tab_id: str | None = None) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)
        safe_url, _ips = self._validate_url(url)
        return self._executor.submit(self._navigate_tab_sync, sess, tab, safe_url).result(timeout=30)

    def click(
        self,
        user_id: int,
        session_id: str,
        *,
        tab_id: str | None = None,
        ref: int | None = None,
        x: float | None = None,
        y: float | None = None,
        expected_origin: str | None = None,
        user_confirmed: bool = False,
    ) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        if ref is not None:
            meta = next((e for e in tab.elements_cache if e.get("ref") == ref), None)
            if meta is None:
                raise BrowserSessionError("Element reference is stale for this tab. Refresh snapshot and retry.")
            reason = url_guard.detect_sensitive_action(meta.get("label", ""), meta.get("type", ""), meta.get("name", ""))
            if reason and not user_confirmed:
                sess.log("approval_required", reason, status="paused", tab_id=tab.tab_id)
                return {
                    "approval_required": True,
                    "reason": reason,
                    "element": meta,
                    "session": sess.public_meta(tab),
                }

        def _do_click() -> dict[str, Any]:
            self._check_origin_pin(tab, expected_origin)
            if ref is not None:
                loc = tab.page.locator(f'[data-samajh-ref="{int(ref)}"]').first
                loc.click(timeout=ACTION_TIMEOUT_MS)
                sess.log("click", f"Clicked element #{ref}", tab_id=tab.tab_id)
            elif x is not None and y is not None:
                cx = max(0, min(sess.viewport_width, float(x)))
                cy = max(0, min(sess.viewport_height, float(y)))
                tab.page.mouse.click(cx, cy)
                sess.log("click", f"Clicked viewport ({int(cx)}, {int(cy)})", tab_id=tab.tab_id)
            else:
                raise BrowserSessionError("Provide either element ref or coordinates.")
            try:
                tab.page.wait_for_load_state("domcontentloaded", timeout=4000)
            except Exception:  # noqa: BLE001
                pass
            post_url = tab.page.url or "about:blank"
            if post_url != "about:blank":
                try:
                    self._validate_url(post_url)
                except url_guard.UnsafeURLError as exc:
                    tab.page.goto("about:blank")
                    sess.log("redirect_blocked", str(exc), status="blocked", tab_id=tab.tab_id)
                    raise BrowserSessionError(f"Blocked unsafe post-click redirect: {exc}") from exc
            tab.cache_signature = ""
            sess.record_nav(tab.tab_id, post_url, tab.page.title() or "")
            return self._snapshot_sync(sess, tab, force_inspect=True)

        return self._executor.submit(_do_click).result(timeout=20)

    def fill(
        self,
        user_id: int,
        session_id: str,
        ref: int,
        value: str,
        *,
        tab_id: str | None = None,
        expected_origin: str | None = None,
        user_confirmed: bool = False,
    ) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)
        meta = next((e for e in tab.elements_cache if e.get("ref") == ref), None)
        if meta is None:
            raise BrowserSessionError("Element reference is stale for this tab. Inspect the form again.")

        # HARD NON-OVERRIDABLE BLOCK: never autofill passwords, OTP, CAPTCHA, cards, CVV, ATM/UPI PIN.
        hard_reason = url_guard.is_hard_blocked_field(
            meta.get("label", ""),
            meta.get("type", ""),
            meta.get("name", ""),
            meta.get("autocomplete", ""),
            meta.get("id", ""),
        )
        if hard_reason:
            sess.log("fill_blocked", f"Blocked sensitive control #{ref}: {hard_reason}", status="blocked", tab_id=tab.tab_id)
            return {
                "blocked": True,
                "hard_blocked": True,
                "reason": hard_reason,
                "element": meta,
                "session": sess.public_meta(tab),
            }

        sensitive = url_guard.detect_sensitive_field(
            meta.get("label", ""),
            meta.get("type", ""),
            meta.get("name", ""),
            meta.get("autocomplete", ""),
            meta.get("id", ""),
        )
        if sensitive and not user_confirmed:
            reason = f"Filling sensitive field '{meta.get('label', '')[:50]}' ({sensitive}) requires explicit user approval."
            sess.log("approval_required", reason, status="paused", tab_id=tab.tab_id)
            return {
                "approval_required": True,
                "reason": reason,
                "element": meta,
                "session": sess.public_meta(tab),
            }

        def _do_fill() -> dict[str, Any]:
            self._check_origin_pin(tab, expected_origin)
            loc = tab.page.locator(f'[data-samajh-ref="{int(ref)}"]').first
            tag = (meta.get("tag") or "").lower()
            itype = (meta.get("type") or "").lower()
            if tag == "select":
                self._select_option_loc(loc, meta, value)
            elif itype in ("checkbox", "radio"):
                should_check = str(value).strip().lower() not in ("false", "0", "no", "off", "")
                if itype == "radio":
                    loc.check(timeout=ACTION_TIMEOUT_MS)
                else:
                    loc.set_checked(should_check, timeout=ACTION_TIMEOUT_MS)
            else:
                loc.fill(str(value), timeout=ACTION_TIMEOUT_MS)
            # Never log plaintext field values!
            sess.log("fill", f"Filled '{meta.get('label', '')[:44]}' ([VALUE REDACTED]).", tab_id=tab.tab_id)
            tab.cache_signature = ""
            return self._snapshot_sync(sess, tab, force_inspect=True)

        return self._executor.submit(_do_fill).result(timeout=20)

    def _select_option_loc(self, loc: Any, meta: dict[str, Any], value: str) -> None:
        raw = str(value or "").strip()
        options = meta.get("options") or []
        target_low = raw.lower()
        for opt in options:
            if str(opt.get("value", "")).lower() == target_low:
                loc.select_option(value=opt["value"], timeout=ACTION_TIMEOUT_MS)
                return
        for opt in options:
            if str(opt.get("text", "")).lower() == target_low:
                loc.select_option(label=opt["text"], timeout=ACTION_TIMEOUT_MS)
                return
        for opt in options:
            txt = str(opt.get("text", "")).lower()
            if target_low and (target_low in txt or txt in target_low) and opt.get("value"):
                loc.select_option(value=opt["value"], timeout=ACTION_TIMEOUT_MS)
                return
        loc.select_option(raw, timeout=ACTION_TIMEOUT_MS)

    def fill_batch(
        self,
        user_id: int,
        session_id: str,
        tab_id: str,
        expected_origin: str,
        assignments: list[dict[str, Any]],
        *,
        user_confirmed: bool = False,
        cancel_event: threading.Event | None = None,
    ) -> dict[str, Any]:
        """Fill approved non-blocked fields in one pinned tab and verify each value live."""
        if not user_confirmed:
            raise BrowserSessionError("Explicit user approval is required before filling form fields.")
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        def _do_batch() -> dict[str, Any]:
            self._check_origin_pin(tab, expected_origin)
            results: list[dict[str, Any]] = []
            # Fast batched verification readback in one JS call (booleans ONLY — zero plaintext returned/logged).
            pending_verify: list[dict[str, Any]] = []
            for item in assignments:
                if cancel_event is not None and cancel_event.is_set():
                    results.append({"ref": item.get("ref"), "status": "cancelled", "reason": "Stopped by user."})
                    break
                self._check_origin_pin(tab, expected_origin)
                ref = int(item["ref"])
                val = str(item.get("value", ""))
                meta = next((e for e in tab.elements_cache if e.get("ref") == ref), None)
                if not meta:
                    results.append({"ref": ref, "status": "skipped", "reason": "Element reference no longer present."})
                    continue
                hard_reason = url_guard.is_hard_blocked_field(
                    meta.get("label", ""),
                    meta.get("type", ""),
                    meta.get("name", ""),
                    meta.get("autocomplete", ""),
                    meta.get("id", ""),
                )
                if hard_reason:
                    sess.log("fill_blocked", f"Blocked #{ref} in batch.", status="blocked", tab_id=tab.tab_id)
                    results.append({"ref": ref, "label": meta.get("label", ""), "status": "blocked", "reason": hard_reason})
                    continue
                try:
                    loc = tab.page.locator(f'[data-samajh-ref="{ref}"]').first
                    tag = (meta.get("tag") or "").lower()
                    itype = (meta.get("type") or "").lower()
                    if tag == "select":
                        self._select_option_loc(loc, meta, val)
                    elif itype == "radio":
                        loc.check(timeout=ACTION_TIMEOUT_MS)
                    elif itype == "checkbox":
                        should = val.strip().lower() not in ("false", "0", "no", "off", "")
                        loc.set_checked(should, timeout=ACTION_TIMEOUT_MS)
                    else:
                        loc.fill(val, timeout=ACTION_TIMEOUT_MS)
                    pending_verify.append({"ref": ref, "meta": meta, "expected": val, "idx": len(results)})
                    results.append({"ref": ref, "label": meta.get("label", ""), "status": "filled_unverified", "verified": False})
                except Exception as exc:  # noqa: BLE001
                    results.append({"ref": ref, "label": meta.get("label", ""), "status": "failed", "reason": str(exc)[:100]})

            if pending_verify:
                verify_payload = [
                    {
                        "ref": pv["ref"],
                        "tag": (pv["meta"].get("tag") or "").lower(),
                        "type": (pv["meta"].get("type") or "").lower(),
                        "expected": pv["expected"],
                    }
                    for pv in pending_verify
                ]
                try:
                    flags = tab.page.evaluate(
                        """(items) => items.map((it) => {
                            const el = document.querySelector(`[data-samajh-ref="${it.ref}"]`);
                            if (!el) return false;
                            const exp = String(it.expected || '').trim();
                            if (it.type === 'radio') return Boolean(el.checked);
                            if (it.type === 'checkbox') {
                                const want = !['false', '0', 'no', 'off', ''].includes(exp.toLowerCase());
                                return Boolean(el.checked) === want;
                            }
                            const actual = String(el.value || '').trim();
                            if (it.tag === 'select') {
                                if (actual.toLowerCase() === exp.toLowerCase()) return true;
                                const opt = el.options && el.options[el.selectedIndex];
                                const txt = opt ? String(opt.text || '').trim().toLowerCase() : '';
                                const elow = exp.toLowerCase();
                                return Boolean(exp) && (elow === txt || elow.includes(txt) || txt.includes(elow));
                            }
                            return actual === exp || actual.replace(/,/g, '').toLowerCase() === exp.replace(/,/g, '').toLowerCase();
                        })""",
                        verify_payload,
                    )
                except Exception:  # noqa: BLE001
                    flags = [False] * len(pending_verify)
                for pv, ok in zip(pending_verify, flags):
                    verified = bool(ok)
                    results[pv["idx"]]["status"] = "filled_verified" if verified else "filled_unverified"
                    results[pv["idx"]]["verified"] = verified
                    sess.log(
                        "fill_verified" if verified else "fill_mismatch",
                        f"Field #{pv['ref']} ('{pv['meta'].get('label','')[:36]}') [VALUE REDACTED].",
                        status="ok" if verified else "warn",
                        tab_id=tab.tab_id,
                    )

            tab.cache_signature = ""
            snap = self._snapshot_sync(sess, tab, force_inspect=True)
            return {"results": results, "snapshot": snap}

        return self._executor.submit(_do_batch).result(timeout=45)

    def _verify_one_loc(self, loc: Any, meta: dict[str, Any], expected_value: str) -> bool:
        tag = (meta.get("tag") or "").lower()
        itype = (meta.get("type") or "").lower()
        exp = str(expected_value or "").strip()
        if itype in ("checkbox", "radio"):
            checked = bool(loc.is_checked(timeout=3000))
            if itype == "radio":
                return checked
            want = exp.lower() not in ("false", "0", "no", "off", "")
            return checked == want
        actual = str(loc.input_value(timeout=3000) or "").strip()
        if tag == "select":
            if actual.lower() == exp.lower():
                return True
            selected_txt = loc.evaluate("el => (el.options[el.selectedIndex] ? el.options[el.selectedIndex].text : '')")
            s_low = str(selected_txt or "").strip().lower()
            return bool(exp) and (exp.lower() == s_low or exp.lower() in s_low or s_low in exp.lower())
        return actual == exp or actual.replace(",", "").lower() == exp.replace(",", "").lower()

    def verify_fields(
        self,
        user_id: int,
        session_id: str,
        tab_id: str,
        expected_origin: str,
        checks: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """Verify live DOM values match expected values without returning plaintext."""
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        def _do_verify() -> dict[str, Any]:
            self._check_origin_pin(tab, expected_origin)
            out: list[dict[str, Any]] = []
            for item in checks:
                ref = int(item["ref"])
                meta = next((e for e in tab.elements_cache if e.get("ref") == ref), None)
                if not meta:
                    out.append({"ref": ref, "status": "missing", "verified": False})
                    continue
                if url_guard.is_hard_blocked_field(meta.get("label", ""), meta.get("type", ""), meta.get("name", ""), meta.get("autocomplete", ""), meta.get("id", "")):
                    out.append({"ref": ref, "label": meta.get("label", ""), "status": "blocked", "verified": False})
                    continue
                try:
                    loc = tab.page.locator(f'[data-samajh-ref="{ref}"]').first
                    ok = self._verify_one_loc(loc, meta, str(item.get("expected_value", "")))
                    out.append({"ref": ref, "label": meta.get("label", ""), "status": "matched" if ok else "mismatch", "verified": ok})
                except Exception:  # noqa: BLE001
                    out.append({"ref": ref, "label": meta.get("label", ""), "status": "error", "verified": False})
            return {"tab_id": tab.tab_id, "origin": url_guard.extract_origin(tab.page.url), "checks": out}

        return self._executor.submit(_do_verify).result(timeout=20)

    def scroll(self, user_id: int, session_id: str, direction: str = "down", amount: int = 450, tab_id: str | None = None) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)
        delta = max(100, min(1200, int(amount)))
        if direction == "up":
            delta = -delta

        def _do_scroll() -> dict[str, Any]:
            tab.page.mouse.wheel(0, delta)
            sess.log("scroll", f"Scrolled {'up' if delta < 0 else 'down'} {abs(delta)}px.", tab_id=tab.tab_id)
            return self._snapshot_sync(sess, tab, force_inspect=False, skip_inspect=True)

        return self._executor.submit(_do_scroll).result(timeout=15)

    def history(self, user_id: int, session_id: str, action: str, tab_id: str | None = None) -> dict[str, Any]:
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)

        def _do_hist() -> dict[str, Any]:
            if action == "back":
                tab.page.go_back(wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            elif action == "forward":
                tab.page.go_forward(wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            elif action == "reload":
                tab.page.reload(wait_until="domcontentloaded", timeout=NAV_TIMEOUT_MS)
            else:
                raise BrowserSessionError("Invalid history action.")
            post_url = tab.page.url or "about:blank"
            if post_url != "about:blank":
                try:
                    self._validate_url(post_url)
                except url_guard.UnsafeURLError as exc:
                    tab.page.goto("about:blank")
                    raise BrowserSessionError(f"Blocked unsafe history target: {exc}") from exc
            tab.cache_signature = ""
            sess.log("history", f"Performed {action}.", tab_id=tab.tab_id)
            return self._snapshot_sync(sess, tab, force_inspect=True)

        return self._executor.submit(_do_hist).result(timeout=25)

    def upload_file_bytes(
        self,
        user_id: int,
        session_id: str,
        ref: int,
        file_bytes: bytes,
        safe_filename: str,
        *,
        tab_id: str | None = None,
        expected_origin: str | None = None,
        user_confirmed: bool = False,
    ) -> dict[str, Any]:
        """Attach an explicitly user-approved document to a file input."""
        if not user_confirmed:
            raise BrowserSessionError("Explicit user permission is required before uploading a document.")
        sess = self._get_owned_session(user_id, session_id)
        tab = self._get_tab(sess, tab_id)
        meta = next((e for e in tab.elements_cache if e.get("ref") == ref), None)
        if not meta or meta.get("type") != "file":
            raise BrowserSessionError("Selected element is not a file upload input.")

        clean_name, ext = _sanitize_download_name(safe_filename or "document.pdf")
        if ext in BLOCKED_DOWNLOAD_EXTS:
            raise BrowserSessionError("File type is not allowed for upload.")

        def _do_upload() -> dict[str, Any]:
            self._check_origin_pin(tab, expected_origin)
            with tempfile.TemporaryDirectory(prefix="samajh-up-") as tmpdir:
                tmp_path = os.path.join(tmpdir, clean_name)
                with open(tmp_path, "wb") as fh:
                    fh.write(file_bytes)
                loc = tab.page.locator(f'[data-samajh-ref="{int(ref)}"]').first
                loc.set_input_files(tmp_path, timeout=ACTION_TIMEOUT_MS)
            sess.log("upload", f"Attached approved file '{clean_name}'.", tab_id=tab.tab_id)
            tab.cache_signature = ""
            return self._snapshot_sync(sess, tab, force_inspect=True)

        return self._executor.submit(_do_upload).result(timeout=20)

    def list_downloads(self, user_id: int, session_id: str) -> list[dict[str, Any]]:
        sess = self._get_owned_session(user_id, session_id)
        return [
            {
                "download_id": d["download_id"],
                "filename": d["filename"],
                "size_bytes": d["size_bytes"],
                "origin": d["origin"],
                "saved_at": d["saved_at"],
            }
            for d in sess.downloads.values()
        ]

    def read_download(self, user_id: int, session_id: str, download_id: str) -> tuple[str, bytes]:
        sess = self._get_owned_session(user_id, session_id)
        item = sess.downloads.get(download_id)
        if not item or not os.path.isfile(item["path"]):
            raise BrowserSessionError("Download not found or expired.")
        with open(item["path"], "rb") as fh:
            return item["filename"], fh.read()

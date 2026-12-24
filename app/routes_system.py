"""System info, release update verification, and built-in safe diagnostics.

Security rules:
- Never exposes API keys, tokens, encryption keys, document contents, or user PII.
- Only accepts releases from the configured official GitHub repository (HTTPS).
- Caches GitHub Releases responses for 15 minutes to avoid rate-limiting.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import platform
import re
import time
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request

from . import config, form_matcher, mailer, oauth_google, store, url_guard
from .routes_auth import optional_user

router = APIRouter(prefix="/api/system", tags=["system"])

_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
_VER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)(?:-([A-Za-z0-9.-]+))?$")
_release_cache: dict[str, tuple[float, dict[str, Any]]] = {}
RELEASE_CACHE_TTL = 900  # 15 minutes


def parse_semver(version: str) -> tuple[int, int, int, int, str]:
    m = _VER_RE.match(str(version or "").strip())
    if not m:
        return (0, 0, 0, 0, "")
    pre = m.group(4) or ""
    # Stable (1) ranks higher than prerelease (0)
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), 0 if pre else 1, pre)


def is_newer_version(latest: str, current: str) -> bool:
    return parse_semver(latest)[:4] > parse_semver(current)[:4]


def verify_sha256_bytes(data: bytes, expected_hex: str) -> bool:
    exp = str(expected_hex or "").strip().lower()
    if len(exp) != 64 or not all(c in "0123456789abcdef" for c in exp):
        return False
    actual = hashlib.sha256(data).hexdigest()
    return hmac.compare_digest(actual, exp)


def is_trusted_release_url(url: str) -> bool:
    repo = config.UPDATE_REPO
    if not _REPO_RE.match(repo):
        return False
    raw = str(url or "").strip()
    if not raw.startswith(f"https://github.com/{repo}/releases/"):
        return False
    try:
        url_guard.validate_url(raw, allow_http=False, check_dns=False)
        return True
    except Exception:  # noqa: BLE001
        return False


def _fetch_latest_release(channel: str = "stable") -> dict[str, Any]:
    chan = "beta" if channel == "beta" else "stable"
    repo = config.UPDATE_REPO
    if not _REPO_RE.match(repo):
        return {"available": False, "error": "Invalid update repository configuration."}

    now = time.time()
    cached = _release_cache.get(chan)
    if cached and now - cached[0] < RELEASE_CACHE_TTL:
        return cached[1]

    url = (
        f"https://api.github.com/repos/{repo}/releases?per_page=10"
        if chan == "beta"
        else f"https://api.github.com/repos/{repo}/releases/latest"
    )
    try:
        r = httpx.get(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "Samajh-Updater/2.0"}, timeout=8)
        if r.status_code == 404:
            res = {"checked": True, "has_release": False, "channel": chan, "latest_version": None, "assets": []}
            _release_cache[chan] = (now, res)
            return res
        if r.status_code >= 300:
            return {"checked": False, "error": f"GitHub returned HTTP {r.status_code}", "channel": chan, "assets": []}
        data = r.json()
        rel = data[0] if (chan == "beta" and isinstance(data, list) and data) else (data if isinstance(data, dict) else None)
        if not rel:
            res = {"checked": True, "has_release": False, "channel": chan, "latest_version": None, "assets": []}
            _release_cache[chan] = (now, res)
            return res

        tag = str(rel.get("tag_name") or "").strip()
        assets = []
        for a in rel.get("assets") or []:
            dl = str(a.get("browser_download_url") or "")
            if not is_trusted_release_url(dl):
                continue
            name = str(a.get("name") or "")
            plat = "other"
            low = name.lower()
            if low.endswith(".apk"):
                plat = "android_apk"
            elif low.endswith(".aab"):
                plat = "android_aab"
            elif low.endswith(".exe") or low.endswith(".msi"):
                plat = "windows"
            elif low.endswith(".appimage"):
                plat = "linux_appimage"
            elif low.endswith(".deb"):
                plat = "linux_deb"
            elif low.endswith("sha256sums.txt"):
                plat = "checksums"
            assets.append({
                "name": name,
                "platform": plat,
                "size_bytes": int(a.get("size") or 0),
                "download_url": dl,
            })

        res = {
            "checked": True,
            "has_release": True,
            "channel": chan,
            "prerelease": bool(rel.get("prerelease")),
            "latest_version": tag.lstrip("v"),
            "tag_name": tag,
            "published_at": rel.get("published_at") or "",
            "notes": str(rel.get("body") or "")[:3000],
            "html_url": rel.get("html_url") if is_trusted_release_url(str(rel.get("html_url") or "")) else "",
            "assets": assets,
        }
        _release_cache[chan] = (now, res)
        return res
    except Exception:  # noqa: BLE001
        return {"checked": False, "error": "Could not reach official GitHub Releases.", "channel": chan, "assets": []}


@router.get("/info")
def system_info(channel: str = Query(default="stable")):
    """Public app metadata + safe update discovery from official GitHub Releases."""
    chan = "beta" if channel == "beta" else "stable"
    rel = _fetch_latest_release(chan)
    latest = rel.get("latest_version")
    return {
        "name": "Samajh",
        "version": config.APP_VERSION,
        "channel": chan,
        "repo": config.UPDATE_REPO,
        "env": config.ENV,
        "update_available": bool(latest and is_newer_version(latest, config.APP_VERSION)),
        "latest_version": latest,
        "published_at": rel.get("published_at") or "",
        "release_notes": rel.get("notes") or "",
        "release_url": rel.get("html_url") or f"https://github.com/{config.UPDATE_REPO}/releases",
        "update_checked": bool(rel.get("checked")),
        "update_error": rel.get("error") or "",
        "assets": rel.get("assets") or [],
        "auth_providers": {
            "password": True,
            "google_oauth": oauth_google.is_configured(),
            "email_otp": mailer.is_configured(),
        },
        "platforms": {
            "web": "available",
            "windows": "ci_release",
            "linux": "ci_release",
            "android": "ci_release",
            "ios": "pending_apple_signing",
        },
    }


def _memory_info() -> dict[str, Any]:
    try:
        import resource  # POSIX only

        rss_mb = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1)
        return {"rss_mb": rss_mb}
    except Exception:  # noqa: BLE001
        return {"rss_mb": None}


@router.get("/diagnostics")
async def system_diagnostics(request: Request, user=Depends(optional_user)):
    """Safe citizen & advanced diagnostics — zero secrets, tokens, or PII."""
    bm = getattr(request.app.state, "browser_manager", None)
    browser = bm.browser_status() if (bm is not None and config.BROWSER_ENABLED) else {"available": False, "reason": "Disabled by server configuration."}
    ai_snap = request.app.state.client.snapshot()
    db_ok = True
    try:
        store.count_users()
    except Exception:  # noqa: BLE001
        db_ok = False

    return {
        "ok": db_ok,
        "version": config.APP_VERSION,
        "channel": config.UPDATE_CHANNEL,
        "summary": {
            "samajh_working": db_ok,
            "browser_available": bool(browser.get("available")),
            "sarthi_ai_available": ai_snap["active"] > 0,
            "vault_available": db_ok,
            "auth_google_ready": oauth_google.is_configured(),
            "auth_otp_ready": mailer.is_configured(),
        },
        "advanced": {
            "python": platform.python_version(),
            "os": platform.system(),
            "db_ok": db_ok,
            "db_backend": "sqlite_wal",
            "browser_engine": "playwright_chromium" if browser.get("available") else "unavailable",
            "browser_reason": browser.get("reason", ""),
            "active_browser_sessions": int(browser.get("active_sessions") or 0),
            "active_browser_tabs": int(browser.get("active_tabs") or 0),
            "ai_keys_total": ai_snap["total"],
            "ai_keys_active": ai_snap["active"],
            "signed_in": bool(user),
            "memory": _memory_info(),
            "env": config.ENV,
            "update_repo": config.UPDATE_REPO,
            "checked_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        },
    }


@router.post("/diagnostics/run-check")
async def run_self_check(request: Request, target: str = Query(default="all")):
    """Run non-destructive health, SSRF guard, form matcher, and Vault schema checks."""
    checks: list[dict[str, Any]] = []

    if target in ("all", "health"):
        try:
            store.count_users()
            checks.append({"name": "database", "ok": True, "detail": "SQLite reachable"})
        except Exception:  # noqa: BLE001
            checks.append({"name": "database", "ok": False, "detail": "SQLite check failed"})

    if target in ("all", "browser"):
        bm = getattr(request.app.state, "browser_manager", None)
        st = bm.browser_status() if (bm is not None and config.BROWSER_ENABLED) else {"available": False, "reason": "Disabled"}
        ssrf_blocked = False
        try:
            url_guard.validate_url("http://127.0.0.1:8000/", allow_http=False, check_dns=False)
        except url_guard.UnsafeURLError:
            ssrf_blocked = True
        checks.append({"name": "ssrf_guard", "ok": ssrf_blocked, "detail": "Loopback blocked" if ssrf_blocked else "Guard issue"})
        checks.append({"name": "browser_engine", "ok": bool(st.get("available")), "detail": st.get("reason", "")})

    if target in ("all", "bridge", "vault"):
        doc_types = store.list_document_types()
        sample = form_matcher.analyze_form_fields([
            {"ref": 1, "label": "Full Name", "type": "text", "name": "full_name"},
            {"ref": 2, "label": "OTP Code", "type": "text", "name": "otp_input"},
        ])
        blocked_otp = any(f["hard_blocked"] for f in sample["fields"] if f["ref"] == 2)
        checks.append({"name": "vault_catalogue", "ok": len(doc_types) > 0, "detail": f"{len(doc_types)} document type(s)"})
        checks.append({"name": "sensitive_field_block", "ok": blocked_otp, "detail": "OTP blocked for manual entry" if blocked_otp else "Block failed"})

    return {
        "ok": all(c["ok"] for c in checks if c["name"] != "browser_engine"),
        "checks": checks,
        "ran_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }

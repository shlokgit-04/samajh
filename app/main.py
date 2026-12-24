"""Samajh: understand your paperwork, track the process, get what you are owed.

FastAPI app factory: security headers, exception handlers, AI router, isolated
Playwright browser manager, API routers, and the static PWA front-end.
"""
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.gzip import GZipMiddleware

from . import config, store
from .ai_router import AIRouter
from .browser_service import BrowserManager
from .gemini_client import NoKeysConfigured, PoolExhausted
from .routes_admin import router as admin_router
from .routes_auth import router as auth_router
from .routes_autofill import router as autofill_router
from .routes_docs import router as docs_router
from .routes_pdf import router as pdf_router
from .routes_reco import router as reco_router
from .routes_sarthi import router as sarthi_router
from .routes_scans import router as scans_router
from .routes_system import router as system_router
from .routes_tracker import router as tracker_router
from .routes_vault import router as vault_router
from .routes_zk_vault import router as zk_vault_router

STATIC_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "static")


@asynccontextmanager
async def lifespan(app):
    store.init_db()
    store.cleanup_expired_scans()
    yield
    bm = getattr(app.state, "browser_manager", None)
    if bm is not None:
        try:
            bm.shutdown()
        except Exception:  # noqa: BLE001
            pass


class _StreamingSafeGZipMiddleware:
    """Apply GZip to HTML/CSS/JS/JSON >= 512B while bypassing SSE streams."""

    def __init__(self, app, minimum_size: int = 512):
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=minimum_size)

    async def __call__(self, scope, receive, send):
        if scope.get("type") == "http":
            path = scope.get("path") or ""
            headers = dict(scope.get("headers") or ())
            accept = headers.get(b"accept", b"").decode("latin-1").lower()
            if path.endswith("/stream") or "text/event-stream" in accept:
                await self.app(scope, receive, send)
                return
        await self.gzip(scope, receive, send)


app = FastAPI(title="Samajh", docs_url=None, redoc_url=None, lifespan=lifespan)
app.add_middleware(_StreamingSafeGZipMiddleware, minimum_size=512)
app.state.client = AIRouter()
app.state.browser_manager = BrowserManager()


@app.exception_handler(PoolExhausted)
async def pool_exhausted_handler(request, exc):
    return JSONResponse(status_code=503, content={"error": str(exc)})


@app.exception_handler(NoKeysConfigured)
async def no_keys_handler(request, exc):
    return JSONResponse(
        status_code=503,
        content={
            "error": "AI features need a Gemini or OpenRouter API key. Add GEMINI_API_KEYS in .env or add a key "
                     "through the Admin console; Explore, Tracker, Vault storage, and PDFs work without it."
        },
    )


@app.exception_handler(Exception)
async def unhandled_handler(request, exc):
    return JSONResponse(
        status_code=500,
        content={"error": "Something went wrong on our side. Please try again."},
    )


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    response.headers.setdefault("X-Permitted-Cross-Domain-Policies", "none")
    response.headers.setdefault("Permissions-Policy", "camera=(self), microphone=(), geolocation=()")
    is_https = (
        config.IS_PRODUCTION
        or request.url.scheme == "https"
        or (config.TRUST_PROXY_HEADERS and request.headers.get("x-forwarded-proto", "").lower() == "https")
    )
    if is_https:
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    response.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline' "
        "https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
        "script-src 'self'; worker-src 'self'; connect-src 'self'; frame-src 'self' blob:; "
        "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    )
    if request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    elif request.url.path == "/sw.js":
        response.headers["Cache-Control"] = "no-cache"
    elif request.url.path.endswith((".js", ".css", ".svg", ".png", ".webmanifest")):
        response.headers.setdefault("Cache-Control", "public, max-age=300")
    return response


@app.get("/api/health")
async def health():
    snap = app.state.client.snapshot()
    browser = app.state.browser_manager.browser_status() if config.BROWSER_ENABLED else {"available": False}
    key_entries = {k: config.LANG_NAMES[k] for k in config.SUPPORTED_LANGS}
    return {
        "ok": snap["active"] > 0,
        "status": "healthy",
        "ai_configured": snap["active"] > 0,
        "keys": {"total": snap["total"], "active": snap["active"], "disabled": snap["disabled"]},
        "model": config.GEMMA_MODEL,
        "fallback_model": config.GEMMA_FALLBACK_MODEL,
        "browser_available": bool(browser.get("available")),
        "db": "supabase" if (config.SUPABASE_URL and config.SUPABASE_SERVICE_KEY) else "local",
        "store": "sqlite",
        "auth": True,
        "langs": key_entries,
        "roles": config.ROLE_NAMES,
        "retention_days": config.SCAN_RETENTION_DAYS,
    }


@app.get("/api/privacy")
async def privacy():
    """Honest plain-language privacy note."""
    return {
        "encrypted_vault": True,
        "vault_encryption_model": "zero_knowledge_client_side_aes256gcm_v2_plus_legacy_fernet",
        "zk_vault": {
            "encryption": "AES-256-GCM (client-side Web Crypto)",
            "kdf": "PBKDF2-SHA256 (600,000 iterations)",
            "server_can_decrypt": False,
            "remote_playwright_allowed": False,
            "bridge": "Manifest V3 local browser extension",
        },
        "legacy_scans_model": "server_side_per_user_fernet_not_e2ee",
        "retention_days": config.SCAN_RETENTION_DAYS,
        "no_sale_of_data": True,
        "autofill": "client_side_only_e2ee",
        "client_encrypted_profiles": True,
        "right_to_export": "/api/auth/export",
        "right_to_erasure": "DELETE /api/auth/me",
        "notes": [
            "Passwords are hashed with bcrypt and never stored in plain text.",
            "Sessions are httpOnly, SameSite=Strict cookies with logout revocation and token versioning.",
            "Zero-Knowledge Vault documents, metadata, and extracted fields are encrypted IN YOUR BROWSER "
            "(AES-256-GCM, PBKDF2-SHA256 600k rounds, random per-doc DEK) before upload. Samajh servers and "
            "administrators store ciphertext only and cannot decrypt them.",
            "Trust boundary: the hosting server serves this app's JavaScript; scanned PDFs/photos need local OCR "
            "or manual review (never silently sent to the server or AI); losing both your Vault passphrase and "
            "Recovery Key makes Zero-Knowledge documents permanently unrecoverable (no admin backdoor).",
            "Vault Access Gateway grants are single-use, expiring (max 300s), origin-pinned, and scoped to exact "
            "field names. Remote Playwright is intentionally excluded from Zero-Knowledge autofill.",
            f"Legacy Scans (separated in Vault) use server-side per-user Fernet encryption (NOT zero-knowledge) "
            f"and auto-delete after {config.SCAN_RETENTION_DAYS} days by default.",
            "Autofill profiles are end-to-end encrypted in YOUR browser (AES-256-GCM).",
            "Samajh is not an official government portal and never submits applications, pays fees, or bypasses CAPTCHA/OTP.",
            "You can export your data or erase your account anytime from the Profile panel.",
        ],
    }


app.include_router(auth_router)
app.include_router(admin_router)
app.include_router(docs_router)
app.include_router(sarthi_router)
app.include_router(autofill_router)
app.include_router(vault_router)
app.include_router(zk_vault_router)
app.include_router(scans_router)
app.include_router(tracker_router)
app.include_router(reco_router)
app.include_router(pdf_router)
app.include_router(system_router)

app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")

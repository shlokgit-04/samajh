"""Admin-only AI key vault, model routing configuration, usage stats, and audit logs.

Security guarantees:
- Every route requires server-verified admin privileges (require_admin).
- Mutating routes enforce strict Origin/CSRF verification and admin rate limits.
- API keys are encrypted at rest (Fernet via dedicated HKDF key) before storage.
- Full API keys are NEVER returned in any response or written to logs/audit rows.
"""
from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from . import ai_router, config, security, store
from .routes_auth import require_admin

router = APIRouter(prefix="/api/admin", tags=["admin"])


class AddKeyRequest(BaseModel):
    provider: str = Field(max_length=24)
    label: str = Field(default="", max_length=100)
    api_key: str = Field(min_length=8, max_length=256)
    # Explicit opt-in: newly added keys are private/write-only until admin enables sharing.
    shared_enabled: bool = False


class UpdateKeyRequest(BaseModel):
    label: Optional[str] = Field(default=None, max_length=100)
    enabled: Optional[bool] = None
    shared_enabled: Optional[bool] = None
    api_key: Optional[str] = Field(default=None, min_length=8, max_length=256)


class UpdateAIConfigRequest(BaseModel):
    preferred_provider: Optional[str] = Field(default=None, max_length=24)
    primary_model: Optional[str] = Field(default=None, min_length=2, max_length=100)
    fallback_model: Optional[str] = Field(default=None, min_length=2, max_length=100)
    openrouter_model: Optional[str] = Field(default=None, min_length=2, max_length=120)
    openrouter_fallback_model: Optional[str] = Field(default=None, min_length=2, max_length=120)
    timeout_seconds: Optional[int] = Field(default=None, ge=5, le=90)
    max_outer_retries: Optional[int] = Field(default=None, ge=1, le=3)


class TestDraftKeyRequest(BaseModel):
    provider: str = Field(max_length=24)
    api_key: str = Field(min_length=8, max_length=256)
    model: Optional[str] = Field(default=None, max_length=120)


def _admin_guard(request: Request) -> str:
    ip = security.client_ip(request)
    if not security.rate_limiter.allow("admin", ip):
        raise HTTPException(status_code=429, detail="Too many admin requests. Please wait a minute.")
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    return ip


@router.get("/overview")
async def admin_overview(request: Request, admin=Depends(require_admin)):
    _admin_guard(request)
    router_obj = request.app.state.client
    status = router_obj.admin_status()
    return {
        **status,
        "usage": store.get_usage_summary(),
        "user_count": store.count_users(),
        "browser": request.app.state.browser_manager.browser_status() if hasattr(request.app.state, "browser_manager") else {"available": False},
        "rate_limits": config.RATE_LIMITS,
        "audit": store.list_admin_audit(limit=40),
    }


@router.post("/keys")
async def add_key(req: AddKeyRequest, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    provider = req.provider.strip().lower()
    if provider not in ai_router.SUPPORTED_PROVIDERS:
        raise HTTPException(status_code=400, detail=f"Provider must be one of: {', '.join(ai_router.SUPPORTED_PROVIDERS)}")
    raw_key = req.api_key.strip()
    if any(ch.isspace() for ch in raw_key):
        raise HTTPException(status_code=400, detail="API key cannot contain whitespace.")
    masked = ai_router.mask_api_key(raw_key)
    key_enc = ai_router.encrypt_api_key(raw_key)
    label = (req.label or f"{provider.title()} key").strip()[:100]
    key_id = store.create_ai_key(
        provider, label, masked, key_enc, created_by=admin["id"], shared_enabled=req.shared_enabled
    )
    store.log_admin_audit(admin["id"], admin["email"], "key_added", f"{provider}:{key_id}:{masked}:shared={int(req.shared_enabled)}", ip)
    return {
        "ok": True,
        "id": key_id,
        "provider": provider,
        "label": label,
        "masked": masked,
        "enabled": True,
        "shared_enabled": bool(req.shared_enabled),
    }


@router.patch("/keys/{key_id}")
async def update_key(key_id: int, req: UpdateKeyRequest, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    existing = store.get_ai_key(key_id)
    if not existing:
        raise HTTPException(status_code=404, detail="API key not found.")

    key_enc = None
    masked = None
    if req.api_key is not None:
        raw_key = req.api_key.strip()
        if any(ch.isspace() for ch in raw_key):
            raise HTTPException(status_code=400, detail="API key cannot contain whitespace.")
        key_enc = ai_router.encrypt_api_key(raw_key)
        masked = ai_router.mask_api_key(raw_key)

    ok = store.update_ai_key(
        key_id, enabled=req.enabled, shared_enabled=req.shared_enabled, label=req.label, key_enc=key_enc, masked=masked
    )
    if not ok:
        raise HTTPException(status_code=400, detail="Nothing to update.")
    if key_enc is not None or req.enabled:
        request.app.state.client.reset_key_health(f"db:{key_id}")
    action = "key_rotated" if key_enc is not None else ("key_enabled" if req.enabled else "key_updated")
    if req.enabled is False:
        action = "key_disabled"
    store.log_admin_audit(admin["id"], admin["email"], action, f"{existing['provider']}:{key_id}", ip)
    return {"ok": True, "masked": masked or existing["masked"]}


@router.delete("/keys/{key_id}")
async def delete_key(key_id: int, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    existing = store.get_ai_key(key_id)
    if not existing:
        raise HTTPException(status_code=404, detail="API key not found.")
    store.delete_ai_key(key_id)
    request.app.state.client.reset_key_health(f"db:{key_id}")
    store.log_admin_audit(admin["id"], admin["email"], "key_deleted", f"{existing['provider']}:{key_id}:{existing['masked']}", ip)
    return {"ok": True}


@router.post("/keys/{key_id}/reset")
async def reset_key(key_id: int, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    existing = store.get_ai_key(key_id)
    if not existing:
        raise HTTPException(status_code=404, detail="API key not found.")
    request.app.state.client.reset_key_health(f"db:{key_id}")
    store.log_admin_audit(admin["id"], admin["email"], "key_health_reset", f"{existing['provider']}:{key_id}", ip)
    return {"ok": True}


@router.post("/keys/{key_id}/test")
async def test_stored_key(key_id: int, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    row = store.get_ai_key(key_id, include_blob=True)
    if not row:
        raise HTTPException(status_code=404, detail="API key not found.")
    dec = ai_router.decrypt_api_key(row["key_enc"])
    if not dec:
        raise HTTPException(status_code=500, detail="Stored key could not be decrypted with current APP_SECRET_KEY.")
    res = await asyncio.to_thread(request.app.state.client.test_key_live, row["provider"], dec)
    store.log_admin_audit(admin["id"], admin["email"], "key_tested", f"{row['provider']}:{key_id}:ok={res.get('ok')}", ip)
    return res


@router.post("/keys/test-draft")
async def test_draft_key(req: TestDraftKeyRequest, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    provider = req.provider.strip().lower()
    if provider not in ai_router.SUPPORTED_PROVIDERS:
        raise HTTPException(status_code=400, detail="Unsupported provider.")
    res = await asyncio.to_thread(request.app.state.client.test_key_live, provider, req.api_key.strip(), req.model)
    store.log_admin_audit(admin["id"], admin["email"], "draft_key_tested", f"{provider}:ok={res.get('ok')}", ip)
    return res


@router.put("/config")
async def update_config(req: UpdateAIConfigRequest, request: Request, admin=Depends(require_admin)):
    ip = _admin_guard(request)
    updates = req.model_dump(exclude_none=True)
    if "preferred_provider" in updates and updates["preferred_provider"] not in ai_router.SUPPORTED_PROVIDERS:
        raise HTTPException(status_code=400, detail="preferred_provider must be gemini or openrouter.")
    store.set_ai_config(updates)
    store.log_admin_audit(admin["id"], admin["email"], "model_config_updated", ",".join(sorted(updates.keys())), ip)
    return {"ok": True, "config": ai_router.get_ai_config()}


@router.get("/audit")
async def get_audit(request: Request, admin=Depends(require_admin)):
    _admin_guard(request)
    return {"audit": store.list_admin_audit(limit=100)}

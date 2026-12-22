"""Sarthi API router: persistent encrypted conversations, SSE streaming, attachments, and isolated browser control."""
from __future__ import annotations

import asyncio
import json
import time
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from . import config, doc_intel, sarthi_agent, security, store, url_guard
from .browser_service import BrowserSessionError, BrowserUnavailableError
from .gemini_client import NoKeysConfigured, PoolExhausted
from .routes_auth import get_current_user, optional_user
from .routes_scans import _meta as scan_meta

router = APIRouter(prefix="/api/sarthi", tags=["sarthi"])


class ConversationCreate(BaseModel):
    title: str = Field(default="New conversation", max_length=120)
    lang: str = Field(default="en", max_length=10)


class ConversationUpdate(BaseModel):
    title: Optional[str] = Field(default=None, min_length=1, max_length=120)
    lang: Optional[str] = Field(default=None, max_length=10)
    pinned: Optional[bool] = None


class SarthiStreamRequest(BaseModel):
    message: str = Field(min_length=1, max_length=6000)
    conversation_id: Optional[int] = None
    lang: str = Field(default="en", max_length=10)
    allow_profile: bool = False
    allow_vault: bool = False
    attachment_text: str = Field(default="", max_length=20000)
    attachment_meta: Optional[dict] = None
    attachment_vault_id: Optional[int] = None


class BrowserStartRequest(BaseModel):
    mobile: bool = False
    initial_url: Optional[str] = Field(default=None, max_length=1024)


class BrowserNavigateRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)


class BrowserClickRequest(BaseModel):
    ref: Optional[int] = Field(default=None, ge=1, le=200)
    x: Optional[float] = None
    y: Optional[float] = None
    user_confirmed: bool = False


class BrowserFillRequest(BaseModel):
    ref: int = Field(ge=1, le=200)
    value: str = Field(max_length=2000)
    user_confirmed: bool = False


class BrowserScrollRequest(BaseModel):
    direction: str = Field(default="down")
    amount: int = Field(default=450, ge=100, le=1200)


class BrowserHistoryRequest(BaseModel):
    action: str


class BrowserManualRequest(BaseModel):
    enabled: bool


class BrowserUploadVaultRequest(BaseModel):
    ref: int = Field(ge=1, le=200)
    vault_doc_id: int = Field(ge=1)
    user_confirmed: bool = False


def _dec_str(uid: int, blob: bytes | None, default: str = "") -> str:
    if not blob:
        return default
    raw = security.safe_decrypt(uid, blob)
    return raw.decode("utf-8", errors="replace") if raw else default


def _dec_json(uid: int, blob: bytes | None):
    if not blob:
        return None
    raw = security.safe_decrypt(uid, blob)
    if not raw:
        return None
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None


def _browser_mgr(request: Request):
    return request.app.state.browser_manager


# ---------------------------------------------------------------- conversations

@router.get("/conversations")
async def list_conversations(user=Depends(get_current_user)):
    uid = user["id"]
    rows = store.list_conversations(uid, limit=60)
    return {
        "conversations": [
            {
                "id": r["id"],
                "title": _dec_str(uid, r.get("title_enc"), "Conversation"),
                "lang": r.get("lang", "en"),
                "pinned": bool(r.get("pinned")),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]
    }


@router.post("/conversations")
async def create_conversation(req: ConversationCreate, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    uid = user["id"]
    lang = req.lang if req.lang in config.SUPPORTED_LANGS else "en"
    title = (req.title or "New conversation").strip()[:120]
    cid = store.create_conversation(uid, security.encrypt_for_user(uid, title.encode("utf-8")), lang=lang)
    row = store.get_conversation(uid, cid)
    return {
        "conversation": {
            "id": row["id"],
            "title": title,
            "lang": row["lang"],
            "pinned": bool(row["pinned"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }
    }


@router.get("/conversations/{conv_id}")
async def get_conversation(conv_id: int, user=Depends(get_current_user)):
    uid = user["id"]
    row = store.get_conversation(uid, conv_id)
    if not row:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    msgs = store.list_messages(uid, conv_id, limit=200)
    return {
        "conversation": {
            "id": row["id"],
            "title": _dec_str(uid, row.get("title_enc"), "Conversation"),
            "lang": row["lang"],
            "pinned": bool(row["pinned"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        },
        "messages": [
            {
                "id": m["id"],
                "role": m["role"],
                "content": _dec_str(uid, m.get("content_enc")),
                "meta": _dec_json(uid, m.get("meta_enc")),
                "created_at": m["created_at"],
            }
            for m in msgs
        ],
    }


@router.patch("/conversations/{conv_id}")
async def update_conversation(conv_id: int, req: ConversationUpdate, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    uid = user["id"]
    title_enc = security.encrypt_for_user(uid, req.title.strip()[:120].encode("utf-8")) if req.title is not None else None
    lang = req.lang if (req.lang and req.lang in config.SUPPORTED_LANGS) else None
    ok = store.update_conversation(uid, conv_id, title_enc=title_enc, lang=lang, pinned=req.pinned)
    if not ok:
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return {"ok": True}


@router.delete("/conversations/{conv_id}")
async def delete_conversation(conv_id: int, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not store.delete_conversation(user["id"], conv_id):
        raise HTTPException(status_code=404, detail="Conversation not found.")
    return {"ok": True}


# ---------------------------------------------------------------- attachments (local extract)

@router.post("/attachments/extract")
async def extract_attachment(
    request: Request,
    file: UploadFile = File(...),
    user=Depends(optional_user),
):
    """Validate an attachment (PDF/image) and extract local metadata before sending to AI."""
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("sarthi", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many requests. Please wait a minute.")
    try:
        raw = await security.stream_read_limited(file, config.MAX_CHAT_ATTACHMENT_BYTES)
    except ValueError:
        raise HTTPException(status_code=413, detail="Attachment exceeds 8 MB limit.")
    try:
        prepared, mime = doc_intel.validate_and_prepare_upload(raw, file.filename or "", config.MAX_IMAGE_SIDE)
    except doc_intel.UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    text = ""
    warnings: list[str] = []
    if mime == "application/pdf":
        text, pages, warnings = doc_intel.extract_pdf_text(prepared, max_pages=15, max_chars=20000)
        meta = doc_intel.extract_local_metadata(text, file.filename or "", mime)
        meta["page_count"] = pages
        meta["warnings"] = warnings
    else:
        meta = doc_intel.extract_local_metadata("", file.filename or "", mime)
        warnings.append("Image attachments are validated locally. Use the Document Reader or give AI consent to analyze image text.")
        meta["warnings"] = warnings

    return {
        "ok": True,
        "filename": (file.filename or "attachment")[:100],
        "mime": mime,
        "size": len(prepared),
        "text_preview": meta.get("masked_excerpt", ""),
        "extracted_text": text[:16000],
        "metadata": meta,
        "warnings": warnings,
    }


# ---------------------------------------------------------------- SSE streaming chat

@router.post("/chat/stream")
async def chat_stream(req: SarthiStreamRequest, request: Request, user=Depends(optional_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    ip = security.client_ip(request)
    if not security.rate_limiter.allow("sarthi", ip):
        raise HTTPException(status_code=429, detail="Too many messages just now. Please wait a moment.")

    lang = req.lang if req.lang in config.SUPPORTED_LANGS else "en"
    conv_id = req.conversation_id
    history: list[dict[str, str]] = []
    vault_docs: list[dict] = []
    attach_text = req.attachment_text or ""
    attach_meta = req.attachment_meta

    if user:
        uid = user["id"]
        if conv_id is not None:
            conv = store.get_conversation(uid, conv_id)
            if not conv:
                raise HTTPException(status_code=404, detail="Conversation not found.")
        else:
            short_title = req.message.strip().replace("\n", " ")[:64] or "New conversation"
            conv_id = store.create_conversation(
                uid, security.encrypt_for_user(uid, short_title.encode("utf-8")), lang=lang
            )
        prev = store.list_messages(uid, conv_id, limit=20)
        for m in prev[-6:]:
            history.append({"role": m["role"], "content": _dec_str(uid, m.get("content_enc"))})
        # Persist user message encrypted.
        store.add_message(
            uid, conv_id, "user",
            security.encrypt_for_user(uid, req.message.encode("utf-8")),
            security.encrypt_for_user(uid, json.dumps({"lang": lang}).encode("utf-8")),
        )
        if req.allow_vault:
            vault_docs = [scan_meta(uid, r) for r in store.list_scans(uid)]
            store.log_vault_audit(uid, "sarthi_metadata_match_authorized", ip=ip)
        if req.attachment_vault_id is not None:
            if not req.allow_vault:
                raise HTTPException(status_code=403, detail="Authorize Vault access before attaching a Vault document.")
            vrow = store.get_scan(uid, req.attachment_vault_id)
            if not vrow:
                raise HTTPException(status_code=404, detail="Referenced Vault document not found.")
            attach_text = _dec_str(uid, vrow.get("extracted_text_enc"))
            attach_meta = _dec_json(uid, vrow.get("metadata_enc"))

    initial_state: sarthi_agent.SarthiState = {
        "user_message": req.message,
        "lang": lang,
        "user_profile": {"role": user["role"], "area": user["area"], "lang": user["lang"]} if (user and req.allow_profile) else None,
        "allow_profile": bool(user and req.allow_profile),
        "allow_vault": bool(user and req.allow_vault),
        "vault_docs": vault_docs,
        "attachment_text": attach_text,
        "attachment_meta": attach_meta,
        "history": history,
    }

    ai_router = request.app.state.client

    async def event_gen():
        if conv_id is not None:
            yield f"event: conversation\ndata: {json.dumps({'conversation_id': conv_id})}\n\n"
        queue: asyncio.Queue = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def _producer():
            try:
                for ev in sarthi_agent.run_sarthi_stream(ai_router, initial_state):
                    loop.call_soon_threadsafe(queue.put_nowait, ev)
            except NoKeysConfigured:
                loop.call_soon_threadsafe(queue.put_nowait, {
                    "event": "error",
                    "data": {
                        "code": "no_keys",
                        "message": "No AI API key is configured yet. An administrator can add a Gemini or OpenRouter key in the Admin console. All non-AI features (Explore, Vault, Tracker) remain available.",
                    },
                })
            except PoolExhausted:
                loop.call_soon_threadsafe(queue.put_nowait, {
                    "event": "error",
                    "data": {
                        "code": "pool_exhausted",
                        "message": "All configured AI providers are temporarily busy or rate-limited. Please try again shortly.",
                    },
                })
            except Exception:  # noqa: BLE001
                loop.call_soon_threadsafe(queue.put_nowait, {
                    "event": "error",
                    "data": {"code": "server_error", "message": "Sarthi could not complete this reply. Please retry."},
                })
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        loop.run_in_executor(None, _producer)

        started = time.monotonic()
        while True:
            item = await queue.get()
            if item is None:
                break
            ev_name = item["event"]
            data = item["data"]
            if ev_name == "done":
                tr = data.get("trace") or {}
                store.record_usage(
                    kind="sarthi",
                    provider=tr.get("provider", ""),
                    model=tr.get("model", ""),
                    lang=lang,
                    latency_ms=int((time.monotonic() - started) * 1000),
                    ok=True,
                )
                if user and conv_id is not None:
                    uid = user["id"]
                    meta_obj = {
                        "steps": data.get("steps", []),
                        "portal_url": data.get("portal_url"),
                        "vault_match": data.get("vault_match"),
                        "trace": tr,
                    }
                    store.add_message(
                        uid, conv_id, "assistant",
                        security.encrypt_for_user(uid, (data.get("reply") or "").encode("utf-8")),
                        security.encrypt_for_user(uid, json.dumps(meta_obj, ensure_ascii=False).encode("utf-8")),
                    )
            elif ev_name == "error":
                store.record_usage(kind="sarthi", lang=lang, latency_ms=int((time.monotonic() - started) * 1000), ok=False)
            yield f"event: {ev_name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------- integrated browser

@router.get("/browser/status")
async def browser_status(request: Request):
    if not config.BROWSER_ENABLED:
        return {"available": False, "reason": "Integrated browser automation is disabled by server configuration."}
    return _browser_mgr(request).browser_status()


@router.post("/browser/sessions")
async def start_browser_session(req: BrowserStartRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not config.BROWSER_ENABLED:
        raise HTTPException(status_code=503, detail="Integrated browser automation is disabled on this server.")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions. Please slow down.")

    mgr = _browser_mgr(request)
    try:
        meta = await asyncio.to_thread(mgr.create_session, user["id"], req.mobile)
        if req.initial_url:
            meta = await asyncio.to_thread(mgr.navigate, user["id"], meta["session_id"], req.initial_url)
        return meta
    except BrowserUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except url_guard.UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/browser/sessions/{session_id}/navigate")
async def browser_navigate(session_id: str, req: BrowserNavigateRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        return await asyncio.to_thread(_browser_mgr(request).navigate, user["id"], session_id, req.url)
    except url_guard.UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/browser/sessions/{session_id}/snapshot")
async def browser_snapshot(session_id: str, request: Request, user=Depends(get_current_user)):
    try:
        return await asyncio.to_thread(_browser_mgr(request).snapshot, user["id"], session_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/click")
async def browser_click(session_id: str, req: BrowserClickRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        return await asyncio.to_thread(
            _browser_mgr(request).click,
            user["id"], session_id, ref=req.ref, x=req.x, y=req.y, user_confirmed=req.user_confirmed,
        )
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/browser/sessions/{session_id}/fill")
async def browser_fill(session_id: str, req: BrowserFillRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        return await asyncio.to_thread(
            _browser_mgr(request).fill,
            user["id"], session_id, req.ref, req.value, user_confirmed=req.user_confirmed,
        )
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/browser/sessions/{session_id}/scroll")
async def browser_scroll(session_id: str, req: BrowserScrollRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        return await asyncio.to_thread(_browser_mgr(request).scroll, user["id"], session_id, req.direction, req.amount)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/history")
async def browser_history(session_id: str, req: BrowserHistoryRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if req.action not in ("back", "forward", "reload"):
        raise HTTPException(status_code=400, detail="action must be back, forward, or reload.")
    try:
        return await asyncio.to_thread(_browser_mgr(request).history, user["id"], session_id, req.action)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/manual")
async def browser_manual(session_id: str, req: BrowserManualRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        return _browser_mgr(request).set_manual_control(user["id"], session_id, req.enabled)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/upload-vault")
async def browser_upload_vault(session_id: str, req: BrowserUploadVaultRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not req.user_confirmed:
        raise HTTPException(status_code=400, detail="Explicit confirmation is required before uploading a Vault document.")
    uid = user["id"]
    row = store.get_scan(uid, req.vault_doc_id)
    if not row:
        raise HTTPException(status_code=404, detail="Vault document not found.")
    blob = security.safe_decrypt(uid, row["blob_enc"])
    if blob is None:
        raise HTTPException(status_code=500, detail="Could not decrypt Vault document.")
    ext = doc_intel.ALLOWED_MIME_TYPES.get(row.get("mime") or "application/pdf", ".pdf")
    try:
        res = await asyncio.to_thread(
            _browser_mgr(request).upload_file_bytes,
            uid, session_id, req.ref, blob, f"document-{req.vault_doc_id}{ext}", user_confirmed=True,
        )
        store.log_vault_audit(uid, "uploaded_to_browser_approved", doc_id=req.vault_doc_id, ip=security.client_ip(request))
        return res
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/browser/sessions/{session_id}")
async def close_browser_session(session_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    closed = _browser_mgr(request).close_session(user["id"], session_id)
    if not closed:
        raise HTTPException(status_code=404, detail="Browser session not found.")
    return {"ok": True}

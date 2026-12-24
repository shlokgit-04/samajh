"""Sarthi API router: encrypted conversations, multi-tab isolated browser, agent SSE execution, and safe downloads."""
from __future__ import annotations

import asyncio
import json
import mimetypes
import time
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

from . import (
    agent_permissions,
    config,
    doc_intel,
    form_matcher,
    sarthi_agent,
    sarthi_executor,
    security,
    store,
    url_guard,
)
from .browser_service import BrowserSessionError, BrowserUnavailableError, OriginMismatchError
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


class BrowserTabCreateRequest(BaseModel):
    url: Optional[str] = Field(default=None, max_length=2048)
    activate: bool = True


class BrowserNavigateRequest(BaseModel):
    url: str = Field(min_length=1, max_length=2048)
    tab_id: Optional[str] = Field(default=None, max_length=40)


class BrowserClickRequest(BaseModel):
    tab_id: Optional[str] = Field(default=None, max_length=40)
    expected_origin: Optional[str] = Field(default=None, max_length=240)
    ref: Optional[int] = Field(default=None, ge=1, le=200)
    x: Optional[float] = None
    y: Optional[float] = None
    user_confirmed: bool = False
    approval_token: Optional[str] = Field(default=None, max_length=128)


class BrowserFillRequest(BaseModel):
    tab_id: Optional[str] = Field(default=None, max_length=40)
    expected_origin: Optional[str] = Field(default=None, max_length=240)
    ref: int = Field(ge=1, le=200)
    value: str = Field(max_length=2000)
    user_confirmed: bool = False


class BrowserScrollRequest(BaseModel):
    tab_id: Optional[str] = Field(default=None, max_length=40)
    direction: str = Field(default="down")
    amount: int = Field(default=450, ge=100, le=1200)


class BrowserHistoryRequest(BaseModel):
    tab_id: Optional[str] = Field(default=None, max_length=40)
    action: str


class BrowserManualRequest(BaseModel):
    enabled: bool


class BrowserUploadVaultRequest(BaseModel):
    tab_id: Optional[str] = Field(default=None, max_length=40)
    expected_origin: Optional[str] = Field(default=None, max_length=240)
    ref: int = Field(ge=1, le=200)
    vault_doc_id: int = Field(ge=1)
    user_confirmed: bool = False


class BrowserVerifyItem(BaseModel):
    ref: int = Field(ge=1, le=200)
    expected_value: str = Field(max_length=2000)


class BrowserVerifyRequest(BaseModel):
    expected_origin: str = Field(min_length=4, max_length=240)
    checks: list[BrowserVerifyItem] = Field(min_length=1, max_length=80)


class AgentTaskStreamRequest(BaseModel):
    session_id: str = Field(min_length=8, max_length=64)
    tab_id: Optional[str] = Field(default=None, max_length=40)
    goal: str = Field(min_length=1, max_length=2000)
    allow_profile: bool = False
    allow_vault: bool = False
    ai_consent: bool = False
    # Keys ONLY (e.g., ["full_name", "dob"]), NEVER plaintext values!
    profile_keys_present: list[str] = Field(default_factory=list, max_length=40)
    idempotency_key: str = Field(default="", max_length=80)


class AgentApproveRequest(BaseModel):
    tool: str = Field(max_length=40)
    tab_id: str = Field(max_length=40)
    expected_origin: str = Field(max_length=240)
    ref: Optional[int] = Field(default=None, ge=1, le=200)


class AgentFillItem(BaseModel):
    ref: int = Field(ge=1, le=200)
    value: str = Field(max_length=2000)
    source: str = Field(default="user_edit", max_length=24)
    label: str = Field(default="", max_length=140)


class AgentExecuteFillsRequest(BaseModel):
    session_id: str = Field(min_length=8, max_length=64)
    tab_id: str = Field(min_length=2, max_length=40)
    expected_origin: str = Field(min_length=4, max_length=240)
    assignments: list[AgentFillItem] = Field(min_length=1, max_length=60)
    user_approved: bool = False
    allow_profile: bool = False
    allow_vault: bool = False
    idempotency_key: str = Field(default="", max_length=80)


_completed_fill_keys: dict[tuple[int, str], float] = {}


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
                        "message": "No AI API key is configured yet. An administrator can add a Gemini or OpenRouter key in the Admin console. All non-AI features (Explore, Vault, Tracker, Browser Form Matcher) remain available.",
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


# ---------------------------------------------------------------- integrated multi-tab browser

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
            meta = await asyncio.to_thread(mgr.navigate, user["id"], meta["session_id"], req.initial_url, meta["active_tab_id"])
        return meta
    except BrowserUnavailableError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except url_guard.UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.get("/browser/sessions/{session_id}/tabs")
async def browser_list_tabs(session_id: str, request: Request, user=Depends(get_current_user)):
    try:
        return _browser_mgr(request).list_tabs(user["id"], session_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/tabs")
async def browser_create_tab(session_id: str, req: BrowserTabCreateRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        return await asyncio.to_thread(_browser_mgr(request).create_tab, user["id"], session_id, req.url, activate=req.activate)
    except url_guard.UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/browser/sessions/{session_id}/tabs/{tab_id}/activate")
async def browser_activate_tab(session_id: str, tab_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        return await asyncio.to_thread(_browser_mgr(request).switch_tab, user["id"], session_id, tab_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.delete("/browser/sessions/{session_id}/tabs/{tab_id}")
async def browser_close_tab(session_id: str, tab_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        return await asyncio.to_thread(_browser_mgr(request).close_tab, user["id"], session_id, tab_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/tabs/{tab_id}/navigate")
async def browser_tab_navigate(session_id: str, tab_id: str, req: BrowserNavigateRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        return await asyncio.to_thread(_browser_mgr(request).navigate, user["id"], session_id, req.url, tab_id)
    except url_guard.UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/browser/sessions/{session_id}/tabs/{tab_id}/snapshot")
async def browser_tab_snapshot(session_id: str, tab_id: str, request: Request, user=Depends(get_current_user)):
    try:
        return await asyncio.to_thread(_browser_mgr(request).snapshot, user["id"], session_id, tab_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/tabs/{tab_id}/inspect-form")
async def browser_tab_inspect_form(session_id: str, tab_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        insp = await asyncio.to_thread(_browser_mgr(request).inspect_form, user["id"], session_id, tab_id, force=True)
        analysis = form_matcher.analyze_form_fields(insp.get("form_fields", []))
        return {**insp, "analysis": analysis}
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/tabs/{tab_id}/verify")
async def browser_tab_verify(session_id: str, tab_id: str, req: BrowserVerifyRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        checks = [{"ref": c.ref, "expected_value": c.expected_value} for c in req.checks]
        return await asyncio.to_thread(_browser_mgr(request).verify_fields, user["id"], session_id, tab_id, req.expected_origin, checks)
    except OriginMismatchError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/browser/sessions/{session_id}/navigate")
async def browser_navigate(session_id: str, req: BrowserNavigateRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        return await asyncio.to_thread(_browser_mgr(request).navigate, user["id"], session_id, req.url, req.tab_id)
    except url_guard.UnsafeURLError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/browser/sessions/{session_id}/snapshot")
async def browser_snapshot(
    session_id: str,
    request: Request,
    tab_id: Optional[str] = Query(default=None, max_length=40),
    user=Depends(get_current_user),
):
    try:
        return await asyncio.to_thread(_browser_mgr(request).snapshot, user["id"], session_id, tab_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/click")
async def browser_click(session_id: str, req: BrowserClickRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    confirmed = bool(req.user_confirmed)
    if req.approval_token and req.tab_id and req.expected_origin:
        confirmed = agent_permissions.approval_store.consume(
            req.approval_token,
            user_id=user["id"],
            tool="click",
            tab_id=req.tab_id,
            expected_origin=req.expected_origin,
            ref=req.ref,
        )
    try:
        return await asyncio.to_thread(
            _browser_mgr(request).click,
            user["id"],
            session_id,
            tab_id=req.tab_id,
            ref=req.ref,
            x=req.x,
            y=req.y,
            expected_origin=req.expected_origin,
            user_confirmed=confirmed,
        )
    except OriginMismatchError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/browser/sessions/{session_id}/fill")
async def browser_fill(session_id: str, req: BrowserFillRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    try:
        res = await asyncio.to_thread(
            _browser_mgr(request).fill,
            user["id"],
            session_id,
            req.ref,
            req.value,
            tab_id=req.tab_id,
            expected_origin=req.expected_origin,
            user_confirmed=req.user_confirmed,
        )
        if res.get("hard_blocked"):
            return JSONResponse(status_code=403, content=res)
        return res
    except OriginMismatchError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/browser/sessions/{session_id}/scroll")
async def browser_scroll(session_id: str, req: BrowserScrollRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        return await asyncio.to_thread(_browser_mgr(request).scroll, user["id"], session_id, req.direction, req.amount, req.tab_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/history")
async def browser_history(session_id: str, req: BrowserHistoryRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if req.action not in ("back", "forward", "reload"):
        raise HTTPException(status_code=400, detail="action must be back, forward, or reload.")
    try:
        return await asyncio.to_thread(_browser_mgr(request).history, user["id"], session_id, req.action, req.tab_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.post("/browser/sessions/{session_id}/manual")
async def browser_manual(session_id: str, req: BrowserManualRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    try:
        if req.enabled:
            sarthi_executor.task_registry.stop_session_tasks(user["id"], session_id)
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
            uid, session_id, req.ref, blob, f"document-{req.vault_doc_id}{ext}",
            tab_id=req.tab_id, expected_origin=req.expected_origin, user_confirmed=True,
        )
        store.log_vault_audit(uid, "uploaded_to_browser_approved", doc_id=req.vault_doc_id, ip=security.client_ip(request))
        return res
    except OriginMismatchError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/browser/sessions/{session_id}/downloads")
async def browser_list_downloads(session_id: str, request: Request, user=Depends(get_current_user)):
    try:
        return {"downloads": _browser_mgr(request).list_downloads(user["id"], session_id)}
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))


@router.get("/browser/sessions/{session_id}/downloads/{download_id}")
async def browser_get_download(session_id: str, download_id: str, request: Request, user=Depends(get_current_user)):
    try:
        filename, blob = _browser_mgr(request).read_download(user["id"], session_id, download_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    media_type = mimetypes.guess_type(filename)[0] or "application/octet-stream"
    return Response(
        content=blob,
        media_type=media_type,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )


@router.post("/browser/sessions/{session_id}/kill")
async def kill_browser_session(session_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    sarthi_executor.task_registry.stop_session_tasks(user["id"], session_id)
    closed = _browser_mgr(request).kill_session(user["id"], session_id)
    if not closed:
        raise HTTPException(status_code=404, detail="Browser session not found.")
    return {"ok": True, "killed": True}


@router.delete("/browser/sessions/{session_id}")
async def close_browser_session(session_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    sarthi_executor.task_registry.stop_session_tasks(user["id"], session_id)
    closed = _browser_mgr(request).close_session(user["id"], session_id)
    if not closed:
        raise HTTPException(status_code=404, detail="Browser session not found.")
    return {"ok": True}


# ---------------------------------------------------------------- agentic execution & permissions

@router.post("/agent/tasks/stream")
async def agent_task_stream(req: AgentTaskStreamRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("sarthi", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many agent requests. Please wait a moment.")

    mgr = _browser_mgr(request)
    ai_router = request.app.state.client
    uid = user["id"]

    # Validate session ownership before starting SSE stream.
    try:
        mgr.list_tabs(uid, req.session_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))

    async def event_gen():
        queue: asyncio.Queue = asyncio.Queue()
        loop = asyncio.get_running_loop()

        def _producer():
            try:
                for ev in sarthi_executor.run_agent_task_stream(
                    browser_mgr=mgr,
                    ai_router=ai_router,
                    user_id=uid,
                    session_id=req.session_id,
                    tab_id=req.tab_id,
                    goal=req.goal,
                    allow_profile=req.allow_profile,
                    allow_vault=req.allow_vault,
                    ai_consent=req.ai_consent,
                    profile_keys_present=req.profile_keys_present,
                    idempotency_key=req.idempotency_key,
                ):
                    loop.call_soon_threadsafe(queue.put_nowait, ev)
            except Exception as exc:  # noqa: BLE001
                loop.call_soon_threadsafe(queue.put_nowait, {
                    "event": "task_error",
                    "data": {"message": str(exc)[:200] or "Agent task failed."},
                })
            finally:
                loop.call_soon_threadsafe(queue.put_nowait, None)

        loop.run_in_executor(None, _producer)
        while True:
            item = await queue.get()
            if item is None:
                break
            yield f"event: {item['event']}\ndata: {json.dumps(item['data'], ensure_ascii=False)}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


@router.get("/agent/tasks/{task_id}")
async def agent_get_task(task_id: str, user=Depends(get_current_user)):
    t = sarthi_executor.task_registry.get(user["id"], task_id)
    if not t:
        raise HTTPException(status_code=404, detail="Agent task not found.")
    return t.summary()


@router.post("/agent/tasks/{task_id}/stop")
async def agent_stop_task(task_id: str, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    ok = sarthi_executor.task_registry.stop(user["id"], task_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Agent task not found.")
    return {"ok": True, "stopped": True}


@router.post("/agent/tasks/{task_id}/approve")
async def agent_issue_approval(task_id: str, req: AgentApproveRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    task = sarthi_executor.task_registry.get(user["id"], task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Agent task not found.")
    if req.tool not in agent_permissions.ALLOWED_TOOLS:
        raise HTTPException(status_code=400, detail="Unsupported tool for approval.")
    tok = agent_permissions.approval_store.issue(
        user_id=user["id"],
        task_id=task_id,
        tool=req.tool,
        tab_id=req.tab_id,
        expected_origin=req.expected_origin,
        ref=req.ref,
    )
    return tok


@router.post("/agent/tasks/{task_id}/execute-fills")
async def agent_execute_fills(task_id: str, req: AgentExecuteFillsRequest, request: Request, user=Depends(get_current_user)):
    """Execute explicitly approved, non-blocked, origin-pinned form fills and verify live.

    Values are passed transiently in memory straight to Playwright, NEVER stored
    in SQLite, NEVER logged, and NEVER sent to any AI model.
    """
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not security.rate_limiter.allow("browser", security.client_ip(request)):
        raise HTTPException(status_code=429, detail="Too many browser actions.")
    if not req.user_approved:
        raise HTTPException(status_code=403, detail="Explicit user approval is required before filling fields.")

    uid = user["id"]
    task = sarthi_executor.task_registry.get(uid, task_id)
    if not task or task.session_id != req.session_id:
        raise HTTPException(status_code=404, detail="Agent task not found for this session.")

    if req.idempotency_key:
        now = time.time()
        dead = [k for k, ts in _completed_fill_keys.items() if now - ts > 180]
        for k in dead:
            _completed_fill_keys.pop(k, None)
        if (uid, req.idempotency_key) in _completed_fill_keys:
            raise HTTPException(status_code=409, detail="This fill batch was already executed (duplicate prevented).")

    mgr = _browser_mgr(request)
    try:
        tabs_info = mgr.list_tabs(uid, req.session_id)
    except BrowserSessionError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    allowed_tabs = {t["tab_id"] for t in tabs_info["tabs"]}
    if req.tab_id not in allowed_tabs:
        raise HTTPException(status_code=400, detail="Invalid tab reference.")
    tab_meta = next(t for t in tabs_info["tabs"] if t["tab_id"] == req.tab_id)
    live_origin = tab_meta.get("origin", "")

    perm_ctx = agent_permissions.PermissionContext(
        user_id=uid,
        session_id=req.session_id,
        active_tab_id=req.tab_id,
        allowed_tabs=allowed_tabs,
        live_origin=live_origin,
        allow_profile=req.allow_profile,
        allow_vault=req.allow_vault,
        source="user",
        task_id=task_id,
    )

    approved_batch: list[dict] = []
    pre_results: list[dict] = []
    for item in req.assignments:
        dec = agent_permissions.evaluate_action(
            agent_permissions.FillFieldAction(
                tab_id=req.tab_id,
                expected_origin=req.expected_origin,
                ref=item.ref,
                label=item.label,
                source=item.source if item.source in ("profile", "vault", "conversation", "user_edit") else "user_edit",
                reason="User-approved batch fill.",
            ),
            perm_ctx,
        )
        if dec.decision == "deny":
            pre_results.append({
                "ref": item.ref,
                "label": item.label,
                "status": "blocked",
                "verified": False,
                "reason": dec.reason,
            })
            continue
        approved_batch.append({"ref": item.ref, "value": item.value})

    if not approved_batch:
        return {"ok": False, "results": pre_results, "reason": "No permitted fields remained after security checks."}

    try:
        exec_res = await asyncio.to_thread(
            mgr.fill_batch,
            uid,
            req.session_id,
            req.tab_id,
            req.expected_origin,
            approved_batch,
            user_confirmed=True,
            cancel_event=task.cancel_event,
        )
    except OriginMismatchError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except BrowserSessionError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    if req.idempotency_key:
        _completed_fill_keys[(uid, req.idempotency_key)] = time.time()

    all_results = pre_results + exec_res.get("results", [])
    verified_n = sum(1 for r in all_results if r.get("status") == "filled_verified")
    blocked_n = sum(1 for r in all_results if r.get("status") == "blocked")
    task.record_event("fill_result", {
        "tab_id": req.tab_id,
        "origin": req.expected_origin,
        "filled_verified": verified_n,
        "blocked": blocked_n,
        "total": len(all_results),
    })
    task.status = "completed"
    return {
        "ok": True,
        "tab_id": req.tab_id,
        "origin": req.expected_origin,
        "results": all_results,
        "summary": {
            "filled_verified": verified_n,
            "blocked": blocked_n,
            "total": len(all_results),
        },
        "snapshot": exec_res.get("snapshot"),
    }


@router.get("/agent/audit")
async def agent_audit(user=Depends(get_current_user)):
    return {"events": agent_permissions.approval_store.list_audit(user["id"], limit=60)}

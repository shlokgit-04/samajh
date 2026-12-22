"""Encrypted Vault: documents (PDF + images), categories, search, metadata, expiry, matching & audit.

Security model:
- Every file blob, label, description, extracted text, metadata JSON, and AI analysis
  is encrypted at rest with a per-user HKDF-SHA256-derived Fernet key (security.py).
- Note: Server-side encryption allows previews, local extraction, smart matching, and
  consented AI reading. This is NOT end-to-end encryption (unlike client-side Autofill).
- Magic-byte upload validation, streaming size cap, decompression-bomb protection,
  CSRF Origin verification, strict user-level ownership checks, and audit logging.
"""
from __future__ import annotations

import asyncio
import datetime
import hashlib
import json
import time
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from . import config, db, doc_intel, security, store
from .routes_auth import get_current_user
from .routes_docs import run_analysis

router = APIRouter(prefix="/api/scans", tags=["vault"])


class ScanUpdateRequest(BaseModel):
    label: Optional[str] = Field(default=None, min_length=1, max_length=120)
    category: Optional[str] = Field(default=None, max_length=40)
    description: Optional[str] = Field(default=None, max_length=1000)
    issue_date: Optional[str] = Field(default=None, max_length=10)
    expiry_date: Optional[str] = Field(default=None, max_length=10)
    status: Optional[str] = Field(default=None, max_length=24)
    retention_days: Optional[int] = Field(default=None, ge=0, le=3650)
    doc_type: Optional[str] = Field(default=None, max_length=120)
    issuing_authority: Optional[str] = Field(default=None, max_length=160)
    holder_name: Optional[str] = Field(default=None, max_length=120)


class MatchRequest(BaseModel):
    form_id: Optional[str] = Field(default=None, max_length=80)
    scheme_id: Optional[str] = Field(default=None, max_length=80)
    requirements: Optional[list[str]] = None


def _parse_iso_date(val: str | None) -> str | None:
    if not val:
        return None
    s = str(val).strip()[:10]
    try:
        datetime.date.fromisoformat(s)
        return s
    except ValueError:
        raise HTTPException(status_code=400, detail="Dates must use YYYY-MM-DD format.")


def _decrypt_json(user_id: int, blob: bytes | None, default):
    if not blob:
        return default
    raw = security.safe_decrypt(user_id, blob)
    if not raw:
        return default
    try:
        return json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return default


def _decrypt_str(user_id: int, blob: bytes | None) -> str:
    if not blob:
        return ""
    raw = security.safe_decrypt(user_id, blob)
    return raw.decode("utf-8", errors="replace") if raw else ""


def _meta(user_id: int, row: dict) -> dict:
    label_data = {"label": f"Document #{row['id']}", "doc_type": "", "summary": ""}
    loaded = _decrypt_json(user_id, row.get("label_enc"), {})
    if isinstance(loaded, dict):
        label_data.update(loaded)
    extracted = _decrypt_json(user_id, row.get("metadata_enc"), {}) or {}
    description = _decrypt_str(user_id, row.get("description_enc"))
    exp_date = row.get("expiry_date") or (extracted.get("expiry_date") if isinstance(extracted, dict) else None)
    exp_status, days_left = doc_intel.document_expiry_status(exp_date)
    mime = row.get("mime") or "image/jpeg"
    cat = row.get("category") or (extracted.get("category") if isinstance(extracted, dict) else None) or "other"
    return {
        "id": row["id"],
        "label": label_data.get("label", ""),
        "doc_type": label_data.get("doc_type", "") or (extracted.get("doc_type", "") if isinstance(extracted, dict) else ""),
        "summary": label_data.get("summary", ""),
        "category": cat,
        "category_label": doc_intel.CATEGORY_LABELS.get(cat, "Other documents"),
        "description": description,
        "issue_date": row.get("issue_date") or (extracted.get("issue_date") if isinstance(extracted, dict) else None),
        "expiry_date": exp_date,
        "expiry_status": exp_status,
        "days_to_expiry": days_left,
        "status": row.get("status") or "active",
        "retention_days": row.get("retention_days") if row.get("retention_days") is not None else config.SCAN_RETENTION_DAYS,
        "lang": row.get("lang", "en"),
        "mime": mime,
        "is_pdf": mime == "application/pdf",
        "size": row.get("size", 0),
        "created_at": row.get("created_at"),
        "updated_at": row.get("updated_at") or row.get("created_at"),
        "expires_at": row.get("expires_at"),
        "has_analysis": bool(row.get("analysis_enc")),
        "extracted_metadata": extracted,
    }


def _safe_filename(row: dict, scan_id: int) -> str:
    ext = doc_intel.ALLOWED_MIME_TYPES.get(row.get("mime") or "image/jpeg", ".bin")
    return f"samajh-vault-{scan_id}{ext}"


@router.get("/categories")
async def vault_categories():
    return {
        "categories": [{"id": k, "label": doc_intel.CATEGORY_LABELS[k]} for k in doc_intel.DOC_CATEGORIES]
    }


@router.get("/audit")
async def vault_audit(user=Depends(get_current_user)):
    return {"events": store.list_vault_audit(user["id"], limit=60)}


@router.post("/match")
async def match_vault_documents(req: MatchRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    reqs: list[str] = []
    source_name = "Custom checklist"
    if req.form_id:
        form = db.find_form(req.form_id)
        if not form:
            raise HTTPException(status_code=404, detail="Form not found in verified knowledge base.")
        reqs = list(form.get("compulsory_documents") or form.get("documents") or [])
        source_name = form.get("name", req.form_id)
    elif req.scheme_id:
        scheme = db.find_scheme(req.scheme_id)
        if not scheme:
            raise HTTPException(status_code=404, detail="Scheme not found in verified knowledge base.")
        reqs = list(scheme.get("documents") or [])
        source_name = scheme.get("name", req.scheme_id)
    elif req.requirements:
        reqs = [str(r)[:200] for r in req.requirements[:30]]
    else:
        raise HTTPException(status_code=400, detail="Provide form_id, scheme_id, or requirements.")

    docs = [_meta(user["id"], r) for r in store.list_scans(user["id"])]
    result = doc_intel.match_documents(reqs, docs)
    result["source_name"] = source_name
    return result


@router.get("")
async def list_scans(
    request: Request,
    q: str = Query(default="", max_length=100),
    category: str = Query(default="", max_length=40),
    expiry: str = Query(default="", max_length=24),
    user=Depends(get_current_user),
):
    removed = store.cleanup_expired_scans()
    rows = store.list_scans(user["id"])
    docs = [_meta(user["id"], r) for r in rows]

    if category and category in doc_intel.DOC_CATEGORIES:
        docs = [d for d in docs if d["category"] == category]
    if expiry in ("valid", "expiring_soon", "expired", "unknown"):
        docs = [d for d in docs if d["expiry_status"] == expiry]
    if q.strip():
        needle = q.strip().lower()
        docs = [
            d for d in docs
            if needle in " ".join([
                d.get("label", ""),
                d.get("doc_type", ""),
                d.get("category_label", ""),
                d.get("description", ""),
                d.get("summary", ""),
                str((d.get("extracted_metadata") or {}).get("issuing_authority") or ""),
            ]).lower()
        ]

    return {
        "scans": docs,
        "categories": [{"id": k, "label": doc_intel.CATEGORY_LABELS[k]} for k in doc_intel.DOC_CATEGORIES],
        "removed_expired": removed,
        "retention_days": config.SCAN_RETENTION_DAYS,
        "max_scans": config.MAX_SCANS_PER_USER,
        "encryption_model": "server_side_per_user_fernet",
    }


@router.post("")
async def upload_scan(
    request: Request,
    image: UploadFile = File(...),
    label: str = Form(""),
    lang: str = Form("en"),
    category: str = Form(""),
    description: str = Form(""),
    issue_date: str = Form(""),
    expiry_date: str = Form(""),
    retention_days: str = Form(""),
    user=Depends(get_current_user),
):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    ip = security.client_ip(request)
    if not security.rate_limiter.allow("vault", ip):
        raise HTTPException(status_code=429, detail="Too many uploads just now. Please wait a minute and try again.")
    if store.count_scans(user["id"]) >= config.MAX_SCANS_PER_USER:
        raise HTTPException(
            status_code=409,
            detail=f"Your vault holds the maximum of {config.MAX_SCANS_PER_USER} documents. Delete one to save more.",
        )
    if lang not in config.SUPPORTED_LANGS:
        lang = "en"

    try:
        raw = await security.stream_read_limited(image, config.MAX_UPLOAD_BYTES)
    except ValueError:
        raise HTTPException(status_code=413, detail="That file is over 10 MB. Use a smaller file.")
    if not raw:
        raise HTTPException(status_code=400, detail="No file received.")

    try:
        prepared, mime = doc_intel.validate_and_prepare_upload(raw, image.filename or "", config.MAX_IMAGE_SIDE)
    except doc_intel.UploadValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    # Local text extraction & masked metadata (nothing sent to cloud AI during upload).
    extracted_text = ""
    if mime == "application/pdf":
        extracted_text, page_count, warnings = doc_intel.extract_pdf_text(prepared)
        local_meta = doc_intel.extract_local_metadata(extracted_text, image.filename or "", mime)
        local_meta["page_count"] = page_count
        local_meta["extraction_warnings"] = warnings
    else:
        local_meta = doc_intel.extract_local_metadata("", image.filename or "", mime)

    chosen_cat = category.strip() if category.strip() in doc_intel.DOC_CATEGORIES else local_meta.get("category", "other")
    chosen_issue = _parse_iso_date(issue_date) if issue_date.strip() else local_meta.get("issue_date")
    chosen_expiry = _parse_iso_date(expiry_date) if expiry_date.strip() else local_meta.get("expiry_date")
    local_meta["category"] = chosen_cat
    local_meta["issue_date"] = chosen_issue
    local_meta["expiry_date"] = chosen_expiry

    ret_days = config.SCAN_RETENTION_DAYS
    if retention_days.strip():
        try:
            ret_days = max(0, min(3650, int(retention_days.strip())))
        except ValueError:
            raise HTTPException(status_code=400, detail="Retention days must be a number (0 = keep until deleted).")

    doc_label = (label or image.filename or local_meta.get("doc_type") or "Document").strip()[:120]
    meta_label = {
        "label": doc_label,
        "doc_type": local_meta.get("doc_type", ""),
        "summary": "",
    }
    uid = user["id"]
    scan_id = store.create_scan(
        uid,
        security.encrypt_for_user(uid, prepared),
        label_enc=security.encrypt_for_user(uid, json.dumps(meta_label, ensure_ascii=False).encode("utf-8")),
        lang=local_meta.get("detected_language") or lang,
        mime=mime,
        sha256=hashlib.sha256(prepared).hexdigest(),
        category=chosen_cat,
        description_enc=security.encrypt_for_user(uid, description.strip()[:1000].encode("utf-8")) if description.strip() else None,
        issue_date=chosen_issue,
        expiry_date=chosen_expiry,
        status="active",
        retention_days=ret_days,
        extracted_text_enc=security.encrypt_for_user(uid, extracted_text.encode("utf-8")) if extracted_text else None,
        metadata_enc=security.encrypt_for_user(uid, json.dumps(local_meta, ensure_ascii=False).encode("utf-8")),
    )
    store.log_security(user["email"], "scan_saved", ip)
    store.log_vault_audit(uid, "uploaded", doc_id=scan_id, ip=ip)
    return {"ok": True, "scan": _meta(uid, store.get_scan(uid, scan_id))}


@router.get("/{scan_id}")
async def get_scan(scan_id: int, user=Depends(get_current_user)):
    row = store.get_scan(user["id"], scan_id)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found in your vault.")
    out = _meta(user["id"], row)
    out["analysis"] = _decrypt_json(user["id"], row.get("analysis_enc"), None)
    return out


@router.patch("/{scan_id}")
async def update_scan(scan_id: int, req: ScanUpdateRequest, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    uid = user["id"]
    row = store.get_scan(uid, scan_id)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found in your vault.")

    updates: dict = {}
    label_data = _decrypt_json(uid, row.get("label_enc"), {"label": f"Document #{scan_id}", "doc_type": "", "summary": ""})
    extracted = _decrypt_json(uid, row.get("metadata_enc"), {}) or {}

    if req.label is not None:
        label_data["label"] = req.label.strip()[:120]
    if req.doc_type is not None:
        label_data["doc_type"] = req.doc_type.strip()[:120]
        extracted["doc_type"] = req.doc_type.strip()[:120]
    if req.issuing_authority is not None:
        extracted["issuing_authority"] = req.issuing_authority.strip()[:160]
    if req.holder_name is not None:
        extracted["holder_name"] = req.holder_name.strip()[:120]
    if req.category is not None:
        if req.category not in doc_intel.DOC_CATEGORIES:
            raise HTTPException(status_code=400, detail="Unknown document category.")
        updates["category"] = req.category
        extracted["category"] = req.category
    if req.description is not None:
        updates["description_enc"] = security.encrypt_for_user(uid, req.description.strip()[:1000].encode("utf-8"))
    if req.issue_date is not None:
        iso = _parse_iso_date(req.issue_date) if req.issue_date.strip() else None
        updates["issue_date"] = iso
        extracted["issue_date"] = iso
    if req.expiry_date is not None:
        iso = _parse_iso_date(req.expiry_date) if req.expiry_date.strip() else None
        updates["expiry_date"] = iso
        extracted["expiry_date"] = iso
    if req.status is not None:
        if req.status not in ("active", "needs_review", "archived", "expired"):
            raise HTTPException(status_code=400, detail="Invalid status.")
        updates["status"] = req.status
    if req.retention_days is not None:
        ret = int(req.retention_days)
        updates["retention_days"] = ret
        updates["expires_at"] = (
            time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + ret * 86400))
            if ret > 0 else None
        )

    extracted["needs_user_review"] = False
    updates["label_enc"] = security.encrypt_for_user(uid, json.dumps(label_data, ensure_ascii=False).encode("utf-8"))
    updates["metadata_enc"] = security.encrypt_for_user(uid, json.dumps(extracted, ensure_ascii=False).encode("utf-8"))
    store.update_scan_fields(uid, scan_id, **updates)
    store.log_vault_audit(uid, "metadata_updated", doc_id=scan_id, ip=security.client_ip(request))
    return {"ok": True, "scan": _meta(uid, store.get_scan(uid, scan_id))}


@router.get("/{scan_id}/image")
async def get_scan_image(scan_id: int, user=Depends(get_current_user)):
    row = store.get_scan(user["id"], scan_id)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found in your vault.")
    blob = security.safe_decrypt(user["id"], row["blob_enc"])
    if blob is None:
        raise HTTPException(status_code=500, detail="Stored document could not be decrypted.")
    store.log_vault_audit(user["id"], "previewed", doc_id=scan_id)
    return Response(
        content=blob,
        media_type=row.get("mime") or "image/jpeg",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'inline; filename="{_safe_filename(row, scan_id)}"',
        },
    )


@router.get("/{scan_id}/download")
async def download_scan(scan_id: int, request: Request, user=Depends(get_current_user)):
    row = store.get_scan(user["id"], scan_id)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found in your vault.")
    blob = security.safe_decrypt(user["id"], row["blob_enc"])
    if blob is None:
        raise HTTPException(status_code=500, detail="Stored document could not be decrypted.")
    store.log_vault_audit(user["id"], "downloaded", doc_id=scan_id, ip=security.client_ip(request))
    return Response(
        content=blob,
        media_type=row.get("mime") or "image/jpeg",
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Disposition": f'attachment; filename="{_safe_filename(row, scan_id)}"',
        },
    )


@router.post("/{scan_id}/analyze")
async def analyze_stored(
    scan_id: int,
    request: Request,
    lang: str = Form("en"),
    consent: str = Form("1"),
    user=Depends(get_current_user),
):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if str(consent).lower() not in ("1", "true", "on", "yes"):
        raise HTTPException(status_code=400, detail="Explicit consent is required before sending a document to cloud AI.")
    ip = security.client_ip(request)
    if not security.rate_limiter.allow("analyze", ip):
        raise HTTPException(status_code=429, detail="Too many requests just now. Please wait a minute and try again.")
    if lang not in config.SUPPORTED_LANGS:
        raise HTTPException(status_code=400, detail=f"lang must be one of {', '.join(config.SUPPORTED_LANGS)}")
    row = store.get_scan(user["id"], scan_id)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found in your vault.")
    blob = security.safe_decrypt(user["id"], row["blob_enc"])
    if blob is None:
        raise HTTPException(status_code=500, detail="Stored document could not be decrypted.")

    if (row.get("mime") or "") == "application/pdf":
        text = _decrypt_str(user["id"], row.get("extracted_text_enc"))
        if not text.strip():
            raise HTTPException(
                status_code=422,
                detail="This PDF has no selectable text (it may be a scanned copy). Upload a photo of the page to use vision reading.",
            )
        from . import redact
        from .ai_router import extract_json
        from .prompts import analyze_prompt
        from .routes_docs import _days_left, _public_trace
        from .schemas import AnalysisResult

        masked_text, _ = redact.mask_text(text[:12000])
        client = request.app.state.client
        prompt = analyze_prompt(config.LANG_NAMES[lang]) + "\n\n" + doc_intel.wrap_untrusted_data("vault_pdf", masked_text)
        raw_reply, trace = await asyncio.to_thread(client.call, [prompt])
        data = extract_json(raw_reply)
        if not isinstance(data, dict):
            raise HTTPException(status_code=502, detail="The model returned something unreadable. Please try again.")
        result = AnalysisResult(**data)
        payload = result.model_dump()
        payload["deadlines"] = _days_left(payload["deadlines"])
        payload["trace"] = _public_trace(trace)
    else:
        payload = await asyncio.to_thread(run_analysis, request, blob, lang)

    store.update_scan_analysis(
        user["id"], scan_id,
        security.encrypt_for_user(user["id"], json.dumps(payload, ensure_ascii=False).encode("utf-8")),
        lang=lang,
    )
    meta = {
        "label": _meta(user["id"], row)["label"],
        "doc_type": payload.get("document_type", ""),
        "summary": payload.get("summary", ""),
    }
    store.update_scan_label(
        user["id"], scan_id,
        security.encrypt_for_user(user["id"], json.dumps(meta, ensure_ascii=False).encode("utf-8")),
    )
    store.log_vault_audit(user["id"], "ai_analyzed_with_consent", doc_id=scan_id, ip=ip)
    return payload


@router.delete("/{scan_id}")
async def delete_scan(scan_id: int, request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    if not store.delete_scan(user["id"], scan_id):
        raise HTTPException(status_code=404, detail="Document not found in your vault.")
    store.log_security(user["email"], "scan_deleted", security.client_ip(request))
    store.log_vault_audit(user["id"], "deleted", doc_id=scan_id, ip=security.client_ip(request))
    return {"ok": True}


@router.delete("")
async def delete_all(request: Request, user=Depends(get_current_user)):
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    n = store.delete_all_scans(user["id"])
    store.log_security(user["email"], "all_scans_deleted", security.client_ip(request))
    store.log_vault_audit(user["id"], "deleted_all", ip=security.client_ip(request))
    return {"ok": True, "deleted": n}

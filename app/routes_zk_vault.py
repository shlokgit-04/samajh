"""Zero-Knowledge Document Vault + Vault Access Gateway API.

Security guarantees:
- Server receives and stores CIPHERTEXT ONLY (AES-256-GCM blobs wrapped with per-doc
  DEKs wrapped by a user-controlled VMK). APP_SECRET_KEY is NEVER used for zk_* tables.
- Plaintext document magic bytes (%PDF-, JPEG, PNG, WebP) are actively rejected (HTTP 400).
- No decryption keys, passphrases, or recovery codes are ever accepted or stored.
- Even server administrators cannot read, list, or decrypt another user's zk_documents
  or zk_user_keyrings; no admin decrypt/debug endpoint exists.
- Vault Access Gateway enforces authenticated ownership, single-use expiring grants
  (<= 300s), exact HTTPS/same-origin pinning, non-wildcard field allowlists, and
  separate non-implying permission scopes. Audit logs record field NAMES only.
"""
from __future__ import annotations

import base64
import binascii
import json
import secrets
import time
import uuid
from typing import Optional
from urllib.parse import urlparse

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field

from . import config, security, store
from .routes_auth import get_current_user

router = APIRouter(prefix="/api/zk-vault", tags=["zk-vault"])

MAX_CIPHERTEXT_BYTES = 14 * 1024 * 1024  # ~10 MB plaintext + base64/GCM overhead
MAX_META_BYTES = 64 * 1024
MAX_FIELDS_BYTES = 128 * 1024
MAX_ENVELOPE_BYTES = 4 * 1024
MAX_ZK_DOCS_PER_USER = 100
DEFAULT_GRANT_TTL = 120
MAX_GRANT_TTL = 300

PERMISSION_SCOPES = (
    "vault_metadata",
    "selected_fields",
    "autofill_transfer",
    "external_ai_processing",
    "external_file_upload",
    "application_submit",
)
VALID_PURPOSES = ("autofill", "preview", "download", "field_match")
VALID_ENCRYPTION_VERSIONS = ("zk-aes256gcm-v2",)
MIN_KDF_ITERATIONS = 250_000


def _guard_mutation(request: Request, bucket: str = "vault") -> str:
    ip = security.client_ip(request)
    if not security.rate_limiter.allow(bucket, ip):
        raise HTTPException(status_code=429, detail="Too many Vault requests. Please wait a minute.")
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    return ip


def _decode_b64_strict(b64_str: str, max_bytes: int, field_name: str) -> bytes:
    if not b64_str or not isinstance(b64_str, str):
        raise HTTPException(status_code=400, detail=f"Missing ciphertext for {field_name}.")
    try:
        raw = base64.b64decode(b64_str.encode("ascii"), validate=True)
    except (binascii.Error, ValueError, UnicodeEncodeError) as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 ciphertext for {field_name}.") from exc
    if len(raw) < 16:  # AES-GCM authentication tag alone is 16 bytes
        raise HTTPException(status_code=400, detail=f"Ciphertext for {field_name} is too short to contain an AES-GCM tag.")
    if len(raw) > max_bytes:
        raise HTTPException(status_code=413, detail=f"Ciphertext for {field_name} exceeds size limit.")
    return raw


def _reject_plaintext_magic(raw: bytes, field_name: str) -> None:
    """Reject accidental unencrypted file uploads on zero-knowledge endpoints."""
    if (
        raw.startswith(b"%PDF-")
        or raw.startswith(b"\xff\xd8\xff")
        or raw.startswith(b"\x89PNG\r\n\x1a\n")
        or (len(raw) >= 12 and raw.startswith(b"RIFF") and raw[8:12] == b"WEBP")
        or raw.lstrip().startswith((b"{", b"<!DOCTYPE", b"<html", b"<svg"))
    ):
        raise HTTPException(
            status_code=400,
            detail=f"Plaintext payload rejected for {field_name}. Encrypt client-side with AES-256-GCM before uploading.",
        )


def _normalize_origin(origin_str: str, request: Request) -> str:
    raw = (origin_str or "").strip()
    try:
        p = urlparse(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid destination origin.") from exc
    scheme = p.scheme.lower()
    if scheme not in ("https", "http") or not p.netloc:
        raise HTTPException(status_code=400, detail="Destination origin must be a valid https:// origin.")
    if p.username or p.password:
        raise HTTPException(status_code=400, detail="Destination origin must not contain credentials.")
    normalized = f"{scheme}://{p.netloc.lower()}"
    req_host = (request.headers.get("host") or "").strip().lower()
    # Allow http:// ONLY for same-origin requests or localhost dev/test when not in production.
    if scheme == "http" and p.netloc.lower() != req_host and (
        config.IS_PRODUCTION or p.hostname not in ("localhost", "127.0.0.1")
    ):
        raise HTTPException(status_code=400, detail="External destination origins must use HTTPS.")
    return normalized


class KeyringUpsertRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")  # Rejects unexpected plaintext key/passphrase fields!

    key_version: int = Field(ge=1, le=1000)
    kdf_alg: str = Field(default="PBKDF2-SHA256", max_length=32)
    kdf_iterations: int = Field(ge=MIN_KDF_ITERATIONS, le=2_000_000)
    pw_salt: str = Field(min_length=16, max_length=128)
    pw_wrapped_vmk: str = Field(min_length=32, max_length=512)
    pw_iv: str = Field(min_length=12, max_length=64)
    recovery_wrapped_vmk: str = Field(min_length=32, max_length=512)
    recovery_iv: str = Field(min_length=12, max_length=64)
    verification_blob: str = Field(min_length=20, max_length=512)
    verification_iv: str = Field(min_length=12, max_length=64)


class ZkDocumentCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    doc_uuid: Optional[str] = Field(default=None, max_length=64)
    document_type_id: str = Field(min_length=1, max_length=64)
    is_custom: bool = False
    encrypted_file_blob: str
    file_iv: str = Field(min_length=12, max_length=64)
    encrypted_structured_fields: str
    fields_iv: str = Field(min_length=12, max_length=64)
    encrypted_meta_blob: str
    meta_iv: str = Field(min_length=12, max_length=64)
    encrypted_key_envelope: str
    key_iv: str = Field(min_length=12, max_length=64)
    encryption_version: str = Field(default="zk-aes256gcm-v2", max_length=32)
    key_version: int = Field(default=1, ge=1, le=1000)
    schema_version: int = Field(default=1, ge=1, le=100)
    mime_class: str = Field(default="pdf", max_length=24)
    size_bytes: int = Field(ge=0, le=12 * 1024 * 1024)
    processing_status: str = Field(default="stored", max_length=32)
    expires_at: Optional[str] = Field(default=None, max_length=32)


class ZkDocumentUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    encrypted_structured_fields: Optional[str] = None
    fields_iv: Optional[str] = Field(default=None, max_length=64)
    encrypted_meta_blob: Optional[str] = None
    meta_iv: Optional[str] = Field(default=None, max_length=64)
    encrypted_key_envelope: Optional[str] = None
    key_iv: Optional[str] = Field(default=None, max_length=64)
    key_version: Optional[int] = Field(default=None, ge=1, le=1000)
    processing_status: Optional[str] = Field(default=None, max_length=32)
    expires_at: Optional[str] = Field(default=None, max_length=32)


class GatewayGrantRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    doc_uuid: str = Field(min_length=8, max_length=64)
    purpose: str = Field(max_length=32)
    scopes: list[str] = Field(min_length=1, max_length=6)
    requested_fields: list[str] = Field(min_length=1, max_length=20)
    destination_origin: str = Field(min_length=8, max_length=200)
    ttl_seconds: int = Field(default=DEFAULT_GRANT_TTL, ge=15, le=MAX_GRANT_TTL)
    user_approved: bool = False


class GatewayRedeemRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grant_jti: str = Field(min_length=16, max_length=128)
    destination_origin: str = Field(min_length=8, max_length=200)
    scope: str = Field(max_length=40)


# ---------------------------------------------------------------- Phase A: Catalogue

@router.get("/catalogue")
async def get_catalogue(
    q: str = Query(default="", max_length=100),
    category: str = Query(default="", max_length=40),
):
    """Public searchable document-type taxonomy (EN/HI/MR aliases, codes, schemas)."""
    items = store.list_document_types(enabled_only=True)
    if category:
        items = [it for it in items if it["category_id"] == category]
    if q.strip():
        needle = q.strip().lower()
        items = [
            it for it in items
            if needle in " ".join([
                it["document_type_id"],
                it["canonical_name"],
                it["category_label"],
                it["document_code"],
                it["description"],
                " ".join(it.get("aliases", [])),
            ]).lower()
        ]
    categories = []
    seen_cats: set[str] = set()
    for it in store.list_document_types(enabled_only=True):
        if it["category_id"] not in seen_cats:
            seen_cats.add(it["category_id"])
            categories.append({"id": it["category_id"], "label": it["category_label"]})
    return {
        "document_types": items,
        "categories": categories,
        "count": len(items),
        "encryption_model": "zero_knowledge_client_side_aes256gcm",
    }


# ---------------------------------------------------------------- Phase B: Keyring

@router.get("/keyring")
async def get_keyring(user=Depends(get_current_user)):
    row = store.get_zk_keyring(user["id"])
    if not row:
        return {"configured": False, "keyring": None}
    return {"configured": True, "keyring": row}


@router.put("/keyring")
async def upsert_keyring(req: KeyringUpsertRequest, request: Request, user=Depends(get_current_user)):
    ip = _guard_mutation(request)
    if req.kdf_alg != "PBKDF2-SHA256":
        raise HTTPException(status_code=400, detail="Unsupported KDF algorithm.")
    # Validate wrapped blobs are valid base64 with GCM tag length.
    _decode_b64_strict(req.pw_wrapped_vmk, MAX_ENVELOPE_BYTES, "pw_wrapped_vmk")
    _decode_b64_strict(req.recovery_wrapped_vmk, MAX_ENVELOPE_BYTES, "recovery_wrapped_vmk")
    _decode_b64_strict(req.verification_blob, MAX_ENVELOPE_BYTES, "verification_blob")

    store.upsert_zk_keyring(user["id"], req.model_dump())
    store.log_zk_audit(user["id"], None, "keyring", "vault_metadata", "", [], "keyring_saved", ip)
    return {"ok": True, "key_version": req.key_version}


# ---------------------------------------------------------------- Phase B: Encrypted Documents

def _serialize_doc_meta(row: dict) -> dict:
    return {
        "doc_uuid": row["doc_uuid"],
        "document_type_id": row["document_type_id"],
        "is_custom": bool(row["is_custom"]),
        "is_verified_govt_type": not bool(row["is_custom"]) and row["document_type_id"] != "other",
        "encrypted_structured_fields": base64.b64encode(row["encrypted_structured_fields"]).decode("ascii"),
        "fields_iv": row["fields_iv"],
        "encrypted_meta_blob": base64.b64encode(row["encrypted_meta_blob"]).decode("ascii"),
        "meta_iv": row["meta_iv"],
        "encrypted_key_envelope": base64.b64encode(row["encrypted_key_envelope"]).decode("ascii"),
        "key_iv": row["key_iv"],
        "encryption_version": row["encryption_version"],
        "key_version": row["key_version"],
        "schema_version": row["schema_version"],
        "mime_class": row["mime_class"],
        "size_bytes": row["size_bytes"],
        "processing_status": row["processing_status"],
        "expires_at": row.get("expires_at"),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


@router.get("/documents")
async def list_zk_docs(user=Depends(get_current_user)):
    """Return ONLY encrypted metadata/fields/envelopes for the authenticated owner (no file blobs)."""
    rows = store.list_zk_documents(user["id"])
    return {
        "documents": [_serialize_doc_meta(r) for r in rows],
        "count": len(rows),
        "max_documents": MAX_ZK_DOCS_PER_USER,
        "encryption_model": "zero_knowledge_client_side_aes256gcm",
    }


@router.post("/documents")
async def upload_zk_doc(req: ZkDocumentCreateRequest, request: Request, user=Depends(get_current_user)):
    ip = _guard_mutation(request)
    uid = user["id"]
    if not store.get_zk_keyring(uid):
        raise HTTPException(status_code=409, detail="Initialize your Zero-Knowledge Vault keyring before uploading.")
    if len(store.list_zk_documents(uid)) >= MAX_ZK_DOCS_PER_USER:
        raise HTTPException(status_code=409, detail=f"Zero-Knowledge Vault limit ({MAX_ZK_DOCS_PER_USER}) reached.")
    if req.encryption_version not in VALID_ENCRYPTION_VERSIONS:
        raise HTTPException(status_code=400, detail="Unsupported encryption_version.")
    if req.mime_class not in ("pdf", "jpeg", "png", "webp", "image", "unknown"):
        raise HTTPException(status_code=400, detail="Invalid mime_class.")
    if req.processing_status not in ("stored", "awaiting_confirmation", "extraction_completed", "expired"):
        raise HTTPException(status_code=400, detail="Invalid processing_status.")

    is_custom = bool(req.is_custom) or req.document_type_id == "other"
    if not is_custom and not store.get_document_type(req.document_type_id):
        raise HTTPException(status_code=400, detail="Unknown document_type_id. Use is_custom=true for other documents.")

    file_blob = _decode_b64_strict(req.encrypted_file_blob, MAX_CIPHERTEXT_BYTES, "encrypted_file_blob")
    fields_blob = _decode_b64_strict(req.encrypted_structured_fields, MAX_FIELDS_BYTES, "encrypted_structured_fields")
    meta_blob = _decode_b64_strict(req.encrypted_meta_blob, MAX_META_BYTES, "encrypted_meta_blob")
    key_env = _decode_b64_strict(req.encrypted_key_envelope, MAX_ENVELOPE_BYTES, "encrypted_key_envelope")

    # Reject any accidental plaintext payload.
    _reject_plaintext_magic(file_blob, "encrypted_file_blob")
    _reject_plaintext_magic(fields_blob, "encrypted_structured_fields")
    _reject_plaintext_magic(meta_blob, "encrypted_meta_blob")

    doc_uuid = req.doc_uuid.strip() if req.doc_uuid else str(uuid.uuid4())
    try:
        uuid.UUID(doc_uuid)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="doc_uuid must be a valid UUID.") from exc

    store.create_zk_document(uid, {
        "doc_uuid": doc_uuid,
        "document_type_id": "other" if is_custom else req.document_type_id,
        "is_custom": is_custom,
        "encrypted_file_blob": file_blob,
        "file_iv": req.file_iv,
        "encrypted_structured_fields": fields_blob,
        "fields_iv": req.fields_iv,
        "encrypted_meta_blob": meta_blob,
        "meta_iv": req.meta_iv,
        "encrypted_key_envelope": key_env,
        "key_iv": req.key_iv,
        "encryption_version": req.encryption_version,
        "key_version": req.key_version,
        "schema_version": req.schema_version,
        "mime_class": req.mime_class,
        "size_bytes": len(file_blob),
        "processing_status": req.processing_status,
        "expires_at": req.expires_at,
    })
    store.log_zk_audit(uid, doc_uuid, "upload", "vault_metadata", "", [], "stored_encrypted", ip)
    row = store.get_zk_document(uid, doc_uuid, include_file=False)
    return {"ok": True, "document": _serialize_doc_meta(row)}


@router.get("/documents/{doc_uuid}/fields")
async def get_zk_doc_fields(doc_uuid: str, user=Depends(get_current_user)):
    """Compact endpoint returning ONLY encrypted fields + key envelope (no file blob)."""
    row = store.get_zk_document(user["id"], doc_uuid, include_file=False)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found.")
    return {"document": _serialize_doc_meta(row)}


@router.get("/documents/{doc_uuid}/file")
async def get_zk_doc_file(doc_uuid: str, request: Request, user=Depends(get_current_user)):
    row = store.get_zk_document(user["id"], doc_uuid, include_file=True)
    if not row:
        raise HTTPException(status_code=404, detail="Document not found.")
    store.log_zk_audit(user["id"], doc_uuid, "download", "selected_fields", "", [], "ciphertext_served", security.client_ip(request))
    out = _serialize_doc_meta(row)
    out["encrypted_file_blob"] = base64.b64encode(row["encrypted_file_blob"]).decode("ascii")
    out["file_iv"] = row["file_iv"]
    return {"document": out}


@router.patch("/documents/{doc_uuid}")
async def update_zk_doc(doc_uuid: str, req: ZkDocumentUpdateRequest, request: Request, user=Depends(get_current_user)):
    ip = _guard_mutation(request)
    uid = user["id"]
    if not store.get_zk_document(uid, doc_uuid, include_file=False):
        raise HTTPException(status_code=404, detail="Document not found.")
    updates: dict = {}
    if req.encrypted_structured_fields is not None:
        if not req.fields_iv:
            raise HTTPException(status_code=400, detail="fields_iv required when updating encrypted_structured_fields.")
        raw = _decode_b64_strict(req.encrypted_structured_fields, MAX_FIELDS_BYTES, "encrypted_structured_fields")
        _reject_plaintext_magic(raw, "encrypted_structured_fields")
        updates["encrypted_structured_fields"] = raw
        updates["fields_iv"] = req.fields_iv
    if req.encrypted_meta_blob is not None:
        if not req.meta_iv:
            raise HTTPException(status_code=400, detail="meta_iv required when updating encrypted_meta_blob.")
        raw = _decode_b64_strict(req.encrypted_meta_blob, MAX_META_BYTES, "encrypted_meta_blob")
        _reject_plaintext_magic(raw, "encrypted_meta_blob")
        updates["encrypted_meta_blob"] = raw
        updates["meta_iv"] = req.meta_iv
    if req.encrypted_key_envelope is not None:
        if not req.key_iv:
            raise HTTPException(status_code=400, detail="key_iv required when updating encrypted_key_envelope.")
        updates["encrypted_key_envelope"] = _decode_b64_strict(req.encrypted_key_envelope, MAX_ENVELOPE_BYTES, "encrypted_key_envelope")
        updates["key_iv"] = req.key_iv
    if req.key_version is not None:
        updates["key_version"] = req.key_version
    if req.processing_status is not None:
        if req.processing_status not in ("stored", "awaiting_confirmation", "extraction_completed", "expired"):
            raise HTTPException(status_code=400, detail="Invalid processing_status.")
        updates["processing_status"] = req.processing_status
    if req.expires_at is not None:
        updates["expires_at"] = req.expires_at
    if not updates:
        raise HTTPException(status_code=400, detail="No valid updates supplied.")
    store.update_zk_document(uid, doc_uuid, updates)
    store.log_zk_audit(uid, doc_uuid, "update", "vault_metadata", "", [], "updated_encrypted", ip)
    return {"ok": True, "document": _serialize_doc_meta(store.get_zk_document(uid, doc_uuid, include_file=False))}


@router.delete("/documents/{doc_uuid}")
async def delete_zk_doc(doc_uuid: str, request: Request, user=Depends(get_current_user)):
    ip = _guard_mutation(request)
    if not store.delete_zk_document(user["id"], doc_uuid):
        raise HTTPException(status_code=404, detail="Document not found.")
    store.log_zk_audit(user["id"], doc_uuid, "delete", "vault_metadata", "", [], "deleted", ip)
    return {"ok": True}


# ---------------------------------------------------------------- Phase D: Vault Access Gateway

@router.post("/gateway/grants")
async def create_access_grant(req: GatewayGrantRequest, request: Request, user=Depends(get_current_user)):
    ip = _guard_mutation(request)
    uid = user["id"]
    if not req.user_approved:
        store.log_zk_audit(uid, req.doc_uuid, req.purpose, ",".join(req.scopes), "", req.requested_fields, "denied_no_approval", ip)
        raise HTTPException(status_code=403, detail="Explicit user approval is required to issue a Vault access grant.")
    if req.purpose not in VALID_PURPOSES:
        raise HTTPException(status_code=400, detail=f"purpose must be one of: {', '.join(VALID_PURPOSES)}")
    for s in req.scopes:
        if s not in PERMISSION_SCOPES:
            raise HTTPException(status_code=400, detail=f"Unknown permission scope: {s}")
    # Separate permission checks: autofill requires explicit autofill_transfer AND selected_fields.
    if req.purpose == "autofill" and ("autofill_transfer" not in req.scopes or "selected_fields" not in req.scopes):
        raise HTTPException(status_code=403, detail="Autofill grants require both 'selected_fields' and 'autofill_transfer' permissions.")
    # Reject wildcard or oversized field requests.
    clean_fields = []
    for f in req.requested_fields:
        name = str(f).strip()
        if not name or "*" in name or len(name) > 48:
            raise HTTPException(status_code=400, detail="Wildcard or invalid field names are forbidden.")
        if name not in clean_fields:
            clean_fields.append(name)

    origin = _normalize_origin(req.destination_origin, request)
    row = store.get_zk_document(uid, req.doc_uuid, include_file=False)
    if not row:
        store.log_zk_audit(uid, req.doc_uuid, req.purpose, ",".join(req.scopes), origin, clean_fields, "denied_not_owner", ip)
        raise HTTPException(status_code=404, detail="Document not found.")

    grant_jti = secrets.token_urlsafe(24)
    expires_at = int(time.time()) + min(MAX_GRANT_TTL, max(15, req.ttl_seconds))
    store.create_zk_grant({
        "grant_jti": grant_jti,
        "user_id": uid,
        "doc_uuid": req.doc_uuid,
        "purpose": req.purpose,
        "scopes": list(dict.fromkeys(req.scopes)),
        "requested_fields": clean_fields,
        "destination_origin": origin,
        "expires_at": expires_at,
    })
    store.log_zk_audit(uid, req.doc_uuid, req.purpose, ",".join(req.scopes), origin, clean_fields, "grant_issued", ip)
    return {
        "grant_jti": grant_jti,
        "doc_uuid": req.doc_uuid,
        "purpose": req.purpose,
        "scopes": list(dict.fromkeys(req.scopes)),
        "requested_fields": clean_fields,
        "destination_origin": origin,
        "expires_at": expires_at,
        "single_use": True,
    }


@router.post("/gateway/redeem")
async def redeem_access_grant(req: GatewayRedeemRequest, request: Request, user=Depends(get_current_user)):
    ip = _guard_mutation(request)
    uid = user["id"]
    grant = store.get_zk_grant(req.grant_jti)
    if not grant or grant["user_id"] != uid:
        store.log_zk_audit(uid, None, "redeem", req.scope, req.destination_origin, [], "denied_invalid_grant", ip)
        raise HTTPException(status_code=403, detail="Invalid or unauthorized access grant.")
    if grant["revoked"]:
        store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, req.destination_origin, [], "denied_revoked", ip)
        raise HTTPException(status_code=403, detail="Access grant was revoked.")
    if grant["used_at"] is not None:
        store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, req.destination_origin, [], "denied_replay", ip)
        raise HTTPException(status_code=403, detail="Access grant has already been used (single-use).")
    if int(time.time()) > int(grant["expires_at"]):
        store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, req.destination_origin, [], "denied_expired", ip)
        raise HTTPException(status_code=403, detail="Access grant has expired.")

    origin = _normalize_origin(req.destination_origin, request)
    if origin != grant["destination_origin"]:
        store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, origin, [], "denied_origin_mismatch", ip)
        raise HTTPException(status_code=403, detail="Destination origin does not match the approved grant.")

    scopes = json.loads(grant["scopes_json"] or "[]")
    if req.scope not in scopes:
        store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, origin, [], "denied_scope_mismatch", ip)
        raise HTTPException(status_code=403, detail="Requested permission scope was not approved by this grant.")

    if not store.consume_zk_grant(req.grant_jti, uid):
        store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, origin, [], "denied_replay", ip)
        raise HTTPException(status_code=403, detail="Access grant has already been used.")

    include_file = grant["purpose"] in ("preview", "download") and req.scope == "external_file_upload"
    row = store.get_zk_document(uid, grant["doc_uuid"], include_file=include_file)
    if not row:
        raise HTTPException(status_code=404, detail="Document no longer exists.")

    approved_fields = json.loads(grant["requested_fields_json"] or "[]")
    store.log_zk_audit(uid, grant["doc_uuid"], grant["purpose"], req.scope, origin, approved_fields, "redeemed_ok", ip)

    doc_payload = _serialize_doc_meta(row)
    if include_file:
        doc_payload["encrypted_file_blob"] = base64.b64encode(row["encrypted_file_blob"]).decode("ascii")
        doc_payload["file_iv"] = row["file_iv"]
    return {
        "ok": True,
        "approved_fields": approved_fields,
        "destination_origin": origin,
        "purpose": grant["purpose"],
        "document": doc_payload,
        "note": "Encrypted payload only. Decryption and field filtering occur strictly on the user's trusted client.",
    }


@router.post("/gateway/grants/{grant_jti}/revoke")
async def revoke_access_grant(grant_jti: str, request: Request, user=Depends(get_current_user)):
    _guard_mutation(request)
    if not store.revoke_zk_grant(grant_jti, user["id"]):
        raise HTTPException(status_code=404, detail="Grant not found.")
    store.log_zk_audit(user["id"], None, "revoke", "", "", [], "revoked_by_user", security.client_ip(request))
    return {"ok": True}


@router.get("/audit")
async def get_zk_audit(user=Depends(get_current_user)):
    return {"events": store.list_zk_audit(user["id"], limit=80)}

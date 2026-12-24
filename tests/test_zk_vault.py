"""Security & functional tests for Samajh Zero-Knowledge Vault + Access Gateway."""
from __future__ import annotations

import base64
import os
import secrets
import sqlite3
import time
import uuid

import pytest
from fastapi.testclient import TestClient

from app import config, store
from app.main import app


def _b64(n: int = 48) -> str:
    return base64.b64encode(secrets.token_bytes(n)).decode("ascii")


def _b64_cipher(n: int = 48) -> str:
    # Prefix with 0xAA so random synthetic bytes never collide with plaintext magic checks
    # (e.g. 0x7B '{' on ~1/256 runs).
    return base64.b64encode(b"\xaa" + secrets.token_bytes(max(1, n - 1))).decode("ascii")


def _sample_keyring(key_version: int = 1, kdf_iterations: int = 600_000) -> dict:
    return {
        "key_version": key_version,
        "kdf_alg": "PBKDF2-SHA256",
        "kdf_iterations": kdf_iterations,
        "pw_salt": _b64(16),
        "pw_wrapped_vmk": _b64(48),
        "pw_iv": _b64(12),
        "recovery_wrapped_vmk": _b64(48),
        "recovery_iv": _b64(12),
        "verification_blob": _b64(40),
        "verification_iv": _b64(12),
    }


def _sample_doc(doc_type_id: str = "income-certificate", is_custom: bool = False, key_version: int = 1) -> dict:
    return {
        "doc_uuid": str(uuid.uuid4()),
        "document_type_id": doc_type_id,
        "is_custom": is_custom,
        "encrypted_file_blob": _b64_cipher(256),
        "file_iv": _b64(12),
        "encrypted_structured_fields": _b64_cipher(96),
        "fields_iv": _b64(12),
        "encrypted_meta_blob": _b64_cipher(80),
        "meta_iv": _b64(12),
        "encrypted_key_envelope": _b64_cipher(48),
        "key_iv": _b64(12),
        "encryption_version": "zk-aes256gcm-v2",
        "key_version": key_version,
        "schema_version": 1,
        "mime_class": "pdf",
        "size_bytes": 256,
        "processing_status": "stored",
        "expires_at": "2027-06-30",
    }


def _register(client: TestClient, email: str, name: str = "Test Citizen") -> dict:
    r = client.post(
        "/api/auth/register",
        json={
            "email": email,
            "name": name,
            "password": "StrongPassword!123",
            "role": "student",
            "lang": "en",
            "area": "Pune",
            "consent": True,
        },
    )
    assert r.status_code == 200, r.text
    return r.json()["user"]


@pytest.fixture()
def isolated_env(tmp_path, monkeypatch):
    db_file = str(tmp_path / "zk_test.db")
    monkeypatch.setattr(config, "DB_PATH", db_file)
    monkeypatch.setattr(store, "_conn", None)
    store.init_db()
    yield db_file
    if store._conn is not None:
        store._conn.close()
        store._conn = None


def test_catalogue_multilingual_search(isolated_env):
    c = TestClient(app)
    all_res = c.get("/api/zk-vault/catalogue")
    assert all_res.status_code == 200
    body = all_res.json()
    assert body["count"] == 25
    assert len(body["categories"]) >= 7
    assert body["encryption_model"] == "zero_knowledge_client_side_aes256gcm"

    # EN / HI / MR synonym search
    assert any(d["document_type_id"] == "income-certificate" for d in c.get("/api/zk-vault/catalogue?q=income").json()["document_types"])
    assert any(d["document_type_id"] == "aadhaar-card" for d in c.get("/api/zk-vault/catalogue?q=आधार").json()["document_types"])
    assert any(d["document_type_id"] == "income-certificate" for d in c.get("/api/zk-vault/catalogue?q=उत्पन्नाचा दाखला").json()["document_types"])
    assert c.get("/api/zk-vault/catalogue?q=nonexistent_doc_xyz").json()["count"] == 0


def test_keyring_rejects_plaintext_and_weak_kdf(isolated_env):
    c = TestClient(app)
    assert c.get("/api/zk-vault/keyring").status_code == 401
    _register(c, "zk_alice@example.com", "Alice")

    # Reject unexpected plaintext key fields (extra="forbid")
    bad = _sample_keyring()
    bad["passphrase"] = "my-secret-passphrase"
    assert c.put("/api/zk-vault/keyring", json=bad).status_code == 422

    bad2 = _sample_keyring()
    bad2["vmk"] = _b64(32)
    assert c.put("/api/zk-vault/keyring", json=bad2).status_code == 422

    # Reject weak PBKDF2 iteration count
    assert c.put("/api/zk-vault/keyring", json=_sample_keyring(kdf_iterations=10_000)).status_code == 422

    # Valid wrapped keyring succeeds
    assert c.put("/api/zk-vault/keyring", json=_sample_keyring()).status_code == 200
    kr = c.get("/api/zk-vault/keyring").json()
    assert kr["configured"] is True
    assert kr["keyring"]["key_version"] == 1


def test_upload_requires_keyring_and_rejects_plaintext_magic(isolated_env):
    c = TestClient(app)
    _register(c, "zk_bob@example.com", "Bob")

    # Upload before keyring init -> 409
    assert c.post("/api/zk-vault/documents", json=_sample_doc()).status_code == 409

    c.put("/api/zk-vault/keyring", json=_sample_keyring())

    for magic in (
        b"%PDF-1.7 synthetic plaintext secret",
        b"\xff\xd8\xff\xe0" + b"A" * 40,
        b"\x89PNG\r\n\x1a\n" + b"B" * 40,
        b"RIFF\x00\x00\x00\x00WEBP" + b"C" * 40,
        b'{"full_name":"SYNTHETIC_PLAIN_NAME"}',
        b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
    ):
        payload = _sample_doc()
        payload["encrypted_file_blob"] = base64.b64encode(magic).decode("ascii")
        r = c.post("/api/zk-vault/documents", json=payload)
        assert r.status_code == 400, f"Expected 400 for magic {magic[:8]!r}, got {r.status_code}"

    # Valid custom doc stores as unverified custom type
    custom = _sample_doc("my-custom", is_custom=True)
    r = c.post("/api/zk-vault/documents", json=custom)
    assert r.status_code == 200, r.text
    assert r.json()["document"]["is_custom"] is True
    assert r.json()["document"]["is_verified_govt_type"] is False
    assert r.json()["document"]["document_type_id"] == "other"


def test_cross_user_and_admin_isolation(isolated_env):
    alice = TestClient(app)
    bob = TestClient(app)
    admin = TestClient(app)

    alice_u = _register(alice, "alice_iso@example.com", "Alice")
    _register(bob, "bob_iso@example.com", "Bob")
    admin_u = _register(admin, "admin_iso@example.com", "Admin")
    store.update_user(admin_u["id"], is_admin=1)

    alice.put("/api/zk-vault/keyring", json=_sample_keyring())
    doc_payload = _sample_doc("aadhaar-card")
    up = alice.post("/api/zk-vault/documents", json=doc_payload)
    assert up.status_code == 200
    doc_uuid = up.json()["document"]["doc_uuid"]

    # List endpoint omits heavy file blob
    listed = alice.get("/api/zk-vault/documents").json()
    assert listed["count"] == 1
    assert "encrypted_file_blob" not in listed["documents"][0]

    # Bob cannot access Alice's doc, file, fields, PATCH, DELETE, or grant
    assert bob.get(f"/api/zk-vault/documents/{doc_uuid}/fields").status_code == 404
    assert bob.get(f"/api/zk-vault/documents/{doc_uuid}/file").status_code == 404
    assert bob.patch(f"/api/zk-vault/documents/{doc_uuid}", json={"processing_status": "expired"}).status_code == 404
    assert bob.delete(f"/api/zk-vault/documents/{doc_uuid}").status_code == 404
    assert bob.get("/api/zk-vault/documents").json()["count"] == 0
    assert bob.get("/api/zk-vault/keyring").json()["configured"] is False

    # Even Admin CANNOT read Alice's ZK documents, file, fields, keyring, or audit
    assert admin.get("/api/zk-vault/documents").json()["count"] == 0
    assert admin.get(f"/api/zk-vault/documents/{doc_uuid}/fields").status_code == 404
    assert admin.get(f"/api/zk-vault/documents/{doc_uuid}/file").status_code == 404
    assert admin.get("/api/zk-vault/keyring").json()["configured"] is False
    assert alice_u["id"] != admin_u["id"]

    # Confirm no admin decrypt/debug endpoint exists anywhere on the app
    route_paths = {getattr(rt, "path", "") for rt in app.routes}
    for bad_path in ("/api/admin/zk", "/api/admin/decrypt", "/api/zk-vault/admin"):
        assert not any(p.startswith(bad_path) for p in route_paths)


def test_access_gateway_enforces_consent_origin_scope_replay_expiry_revoke(isolated_env):
    alice = TestClient(app)
    bob = TestClient(app)
    _register(alice, "gw_alice@example.com", "Alice")
    _register(bob, "gw_bob@example.com", "Bob")
    alice.put("/api/zk-vault/keyring", json=_sample_keyring())
    doc_uuid = alice.post("/api/zk-vault/documents", json=_sample_doc()).json()["document"]["doc_uuid"]

    # Missing user approval -> 403
    assert alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields", "autofill_transfer"],
        "requested_fields": ["full_name"],
        "destination_origin": "https://scholarships.gov.in",
        "user_approved": False,
    }).status_code == 403

    # Wildcard field -> 400
    assert alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields", "autofill_transfer"],
        "requested_fields": ["*"],
        "destination_origin": "https://scholarships.gov.in",
        "user_approved": True,
    }).status_code == 400

    # Separate permission check: missing autofill_transfer -> 403
    assert alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields"],
        "requested_fields": ["full_name"],
        "destination_origin": "https://scholarships.gov.in",
        "user_approved": True,
    }).status_code == 403

    # External plain http origin -> 400
    assert alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields", "autofill_transfer"],
        "requested_fields": ["full_name"],
        "destination_origin": "http://evil.example.com",
        "user_approved": True,
    }).status_code == 400

    # Valid single-use grant
    g = alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields", "autofill_transfer"],
        "requested_fields": ["full_name", "annual_income"],
        "destination_origin": "https://scholarships.gov.in",
        "ttl_seconds": 120,
        "user_approved": True,
    })
    assert g.status_code == 200, g.text
    jti = g.json()["grant_jti"]

    # Bob cannot redeem Alice's grant
    assert bob.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": jti, "destination_origin": "https://scholarships.gov.in", "scope": "autofill_transfer"
    }).status_code == 403

    # Origin mismatch rejected
    assert alice.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": jti, "destination_origin": "https://phishing.example.com", "scope": "autofill_transfer"
    }).status_code == 403

    # Unapproved scope rejected
    assert alice.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": jti, "destination_origin": "https://scholarships.gov.in", "scope": "external_file_upload"
    }).status_code == 403

    # Valid redeem returns encrypted fields ONLY (no file blob)
    ok = alice.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": jti, "destination_origin": "https://scholarships.gov.in", "scope": "autofill_transfer"
    })
    assert ok.status_code == 200, ok.text
    assert "encrypted_file_blob" not in ok.json()["document"]
    assert ok.json()["approved_fields"] == ["full_name", "annual_income"]

    # Replay rejected
    assert alice.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": jti, "destination_origin": "https://scholarships.gov.in", "scope": "autofill_transfer"
    }).status_code == 403

    # Revoked grant rejected
    g2 = alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields", "autofill_transfer"],
        "requested_fields": ["full_name"],
        "destination_origin": "https://scholarships.gov.in",
        "user_approved": True,
    }).json()["grant_jti"]
    assert alice.post(f"/api/zk-vault/gateway/grants/{g2}/revoke").status_code == 200
    assert alice.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": g2, "destination_origin": "https://scholarships.gov.in", "scope": "autofill_transfer"
    }).status_code == 403

    # Expired grant rejected
    g3 = alice.post("/api/zk-vault/gateway/grants", json={
        "doc_uuid": doc_uuid,
        "purpose": "autofill",
        "scopes": ["selected_fields", "autofill_transfer"],
        "requested_fields": ["full_name"],
        "destination_origin": "https://scholarships.gov.in",
        "ttl_seconds": 15,
        "user_approved": True,
    }).json()["grant_jti"]
    with store._tx() as conn:
        conn.execute("UPDATE zk_access_grants SET expires_at = ? WHERE grant_jti = ?", (int(time.time()) - 5, g3))
    assert alice.post("/api/zk-vault/gateway/redeem", json={
        "grant_jti": g3, "destination_origin": "https://scholarships.gov.in", "scope": "autofill_transfer"
    }).status_code == 403


def test_audit_export_rotation_cascade_and_no_playwright_leak(isolated_env):
    c = TestClient(app)
    u = _register(c, "life@example.com", "Life User")
    c.put("/api/zk-vault/keyring", json=_sample_keyring(key_version=1))
    doc_uuid = c.post("/api/zk-vault/documents", json=_sample_doc(key_version=1)).json()["document"]["doc_uuid"]

    # Key rotation PATCH (no file re-upload)
    assert c.put("/api/zk-vault/keyring", json=_sample_keyring(key_version=2)).status_code == 200
    assert c.patch(f"/api/zk-vault/documents/{doc_uuid}", json={
        "encrypted_key_envelope": _b64(48),
        "key_iv": _b64(12),
        "key_version": 2,
    }).status_code == 200
    assert c.get(f"/api/zk-vault/documents/{doc_uuid}/fields").json()["document"]["key_version"] == 2

    # Audit log has zero plaintext values / keys
    audit = c.get("/api/zk-vault/audit").json()["events"]
    assert len(audit) >= 3
    audit_dump = str(audit).lower()
    assert "pw_wrapped_vmk" not in audit_dump
    assert "encrypted_file_blob" not in audit_dump

    # Export excludes raw ciphertext/keys
    exp = c.get("/api/auth/export").json()
    exp_str = str(exp)
    assert "pw_wrapped_vmk" not in exp_str
    assert "encrypted_file_blob" not in exp_str

    # Account deletion cascades all zk_* rows
    assert c.delete("/api/auth/me").status_code == 200
    conn = sqlite3.connect(isolated_env)
    for tbl, col in (
        ("zk_user_keyrings", "user_id"),
        ("zk_documents", "owner_id"),
        ("zk_access_grants", "user_id"),
        ("zk_access_audit", "user_id"),
    ):
        cnt = conn.execute(f"SELECT COUNT(*) FROM {tbl} WHERE {col} = ?", (u["id"],)).fetchone()[0]
        assert cnt == 0, f"Expected 0 remaining rows in {tbl}, found {cnt}"
    conn.close()

    # Remote Playwright must NEVER reference ZK Vault tables/endpoints
    bs_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), "app", "browser_service.py")
    with open(bs_path, "r", encoding="utf-8") as fh:
        bs_src = fh.read()
    assert "zk_document" not in bs_src
    assert "zk-vault" not in bs_src

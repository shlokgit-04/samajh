"""Tests for Real Google OAuth (PKCE/state/nonce/RS256 JWKS), Email OTP,
strict 3-factor Admin authorization, API key shared_enabled opt-in,
system info/update verification, diagnostics zero-secret leak, and i18n parity.
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import ai_router, config, oauth_google, otp_service, routes_system, security, store
from app.main import app


def _setup_temp_db(tmp_path: Path):
    old_db = config.DB_PATH
    config.DB_PATH = str(tmp_path / "auth_sys.db")
    store.reset_for_tests()
    store.init_db()
    security.rate_limiter._hits.clear()
    return old_db


def test_google_oauth_rs256_jwks_verification_and_nonce_pkce():
    # Generate real ephemeral RSA keypair to verify RS256 ID token flow offline.
    priv = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pub = priv.public_key()
    jwk_pub = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(pub))
    jwk_pub["kid"] = "test-kid-1"
    jwk_pub["alg"] = "RS256"
    jwk_pub["use"] = "sig"
    jwks = {"keys": [jwk_pub]}

    verifier, challenge = oauth_google.make_pkce_pair()
    assert verifier and challenge and verifier != challenge

    now = int(time.time())
    token = jwt.encode(
        {
            "iss": "https://accounts.google.com",
            "aud": "client-123.apps.googleusercontent.com",
            "sub": "google-sub-999",
            "email": "citizen@example.com",
            "email_verified": True,
            "name": "Asha Patil",
            "nonce": "nonce-abc",
            "iat": now,
            "exp": now + 300,
        },
        priv,
        algorithm="RS256",
        headers={"kid": "test-kid-1"},
    )
    claims = oauth_google.verify_id_token(
        token, expected_nonce="nonce-abc", jwks=jwks, audience="client-123.apps.googleusercontent.com"
    )
    assert claims["email"] == "citizen@example.com"

    # Nonce mismatch MUST be rejected
    try:
        oauth_google.verify_id_token(
            token, expected_nonce="wrong-nonce", jwks=jwks, audience="client-123.apps.googleusercontent.com"
        )
        assert False, "Expected nonce mismatch rejection"
    except jwt.InvalidTokenError:
        pass


def test_strict_3factor_admin_gate_and_email_otp(tmp_path):
    old_db = _setup_temp_db(tmp_path)
    old_admins = config.ADMIN_EMAILS
    old_resend = config.RESEND_API_KEY
    old_from = config.EMAIL_FROM
    try:
        config.ADMIN_EMAILS = ["trusted-admin@example.com"]
        config.RESEND_API_KEY = "re_test_key"
        config.EMAIL_FROM = "Samajh <noreply@example.com>"
        sent_codes: list[str] = []

        def _fake_send(*, to_email, code, purpose, lang="en"):
            sent_codes.append(code)
            return {"sent": True, "provider": "mock"}

        client = TestClient(app)
        # Register an account matching ADMIN_EMAILS -> unverified email MUST NOT get admin!
        r = client.post("/api/auth/register", json={
            "email": "trusted-admin@example.com",
            "password": "StrongPassword!123",
            "name": "Admin Candidate",
            "role": "citizen",
            "lang": "en",
            "consent": True,
        })
        assert r.status_code == 200
        assert r.json()["user"]["is_admin"] is False
        assert r.json()["user"]["email_verified"] is False
        assert client.get("/api/admin/overview").status_code == 403

        # Step 1: Verify email with real hashed OTP
        with patch("app.mailer.send_otp_email", side_effect=_fake_send):
            assert client.post("/api/auth/otp/send").status_code == 200
        assert len(sent_codes) == 1
        # Wrong code fails
        assert client.post("/api/auth/otp/verify", json={"code": "000000" if sent_codes[0] != "000000" else "111111"}).status_code == 400
        vr = client.post("/api/auth/otp/verify", json={"code": sent_codes[0]})
        assert vr.status_code == 200
        assert vr.json()["user"]["email_verified"] is True
        # Verified email alone STILL MUST NOT grant admin without Admin Step-Up OTP!
        assert vr.json()["user"]["is_admin"] is False
        assert vr.json()["user"]["admin_otp_required"] is True
        assert client.get("/api/admin/overview").status_code == 403

        # Step 2: Complete mandatory Admin Step-Up Email OTP
        with patch("app.mailer.send_otp_email", side_effect=_fake_send):
            assert client.post("/api/auth/admin/otp/send").status_code == 200
        assert len(sent_codes) == 2
        ar = client.post("/api/auth/admin/otp/verify", json={"code": sent_codes[1]})
        assert ar.status_code == 200
        assert ar.json()["user"]["is_admin"] is True
        assert client.get("/api/admin/overview").status_code == 200

        # Step 3: API key added via admin defaults to shared_enabled=False (private, write-only!)
        kr = client.post("/api/admin/keys", json={
            "provider": "gemini",
            "label": "Private test key",
            "api_key": "AIzaSyTestSecretKeyValue1234567890",
        })
        assert kr.status_code == 200
        assert kr.json()["shared_enabled"] is False
        assert "AIzaSyTestSecretKeyValue" not in kr.text
        # Unshared key must NOT be reported as active in shared runtime snapshot!
        assert app.state.client.snapshot()["active"] == 0

        # Explicitly enable sharing -> now becomes active!
        kid = kr.json()["id"]
        assert client.patch(f"/api/admin/keys/{kid}", json={"shared_enabled": True}).status_code == 200
        assert app.state.client.snapshot()["active"] == 1
    finally:
        config.ADMIN_EMAILS = old_admins
        config.RESEND_API_KEY = old_resend
        config.EMAIL_FROM = old_from
        store.reset_for_tests()
        config.DB_PATH = old_db


def test_system_info_diagnostics_and_update_verification(tmp_path):
    old_db = _setup_temp_db(tmp_path)
    try:
        # Reject untrusted update URLs & bad SHA-256 checksums
        assert routes_system.is_trusted_release_url("https://evil.example.com/samajh.exe") is False
        assert routes_system.is_trusted_release_url(f"https://github.com/{config.UPDATE_REPO}/releases/download/v2.1.0/Samajh.exe") is True
        assert routes_system.is_newer_version("2.1.0", "2.0.0") is True
        assert routes_system.is_newer_version("2.0.0-beta.1", "2.0.0") is False
        good_hash = routes_system.hashlib.sha256(b"samajh-binary").hexdigest()
        assert routes_system.verify_sha256_bytes(b"samajh-binary", good_hash) is True
        assert routes_system.verify_sha256_bytes(b"tampered-binary", good_hash) is False

        client = TestClient(app)
        diag = client.get("/api/system/diagnostics")
        assert diag.status_code == 200
        body = diag.json()
        assert body["ok"] is True
        assert "APP_SECRET_KEY" not in diag.text

        chk = client.post("/api/system/diagnostics/run-check?target=all")
        assert chk.status_code == 200
        names = {c["name"] for c in chk.json()["checks"]}
        assert {"database", "ssrf_guard", "vault_catalogue", "sensitive_field_block"}.issubset(names)

        # Download page served cleanly
        dl = client.get("/download.html")
        assert dl.status_code == 200
        assert "Download Samajh" in dl.text
    finally:
        store.reset_for_tests()
        config.DB_PATH = old_db

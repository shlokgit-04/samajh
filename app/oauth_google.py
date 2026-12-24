"""Real Google OAuth 2.0 / OpenID Connect with PKCE (S256), state, nonce, and
RS256 ID token verification against Google's public JWKS certificates.

Zero extra dependencies beyond httpx + PyJWT + cryptography (already installed).
"""
from __future__ import annotations

import base64
import hashlib
import secrets
import time
from urllib.parse import urlencode

import httpx
import jwt

from . import config

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
GOOGLE_ISSUERS = ("https://accounts.google.com", "accounts.google.com")

_jwks_cache: dict = {"keys": None, "fetched_at": 0.0}


def is_configured() -> bool:
    return bool(config.GOOGLE_CLIENT_ID and config.GOOGLE_CLIENT_SECRET)


def make_pkce_pair() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def build_authorization_url(*, redirect_uri: str, state: str, nonce: str, code_challenge: str) -> str:
    params = {
        "client_id": config.GOOGLE_CLIENT_ID,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
        "prompt": "select_account",
        "access_type": "online",
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


def fetch_google_jwks(*, force: bool = False) -> dict:
    now = time.time()
    if not force and _jwks_cache["keys"] and now - _jwks_cache["fetched_at"] < 3600:
        return _jwks_cache["keys"]
    r = httpx.get(GOOGLE_JWKS_URL, timeout=10)
    r.raise_for_status()
    data = r.json()
    _jwks_cache["keys"] = data
    _jwks_cache["fetched_at"] = now
    return data


def exchange_code_for_tokens(*, code: str, redirect_uri: str, code_verifier: str) -> dict:
    r = httpx.post(
        GOOGLE_TOKEN_URL,
        data={
            "code": code,
            "client_id": config.GOOGLE_CLIENT_ID,
            "client_secret": config.GOOGLE_CLIENT_SECRET,
            "redirect_uri": redirect_uri,
            "grant_type": "authorization_code",
            "code_verifier": code_verifier,
        },
        timeout=12,
    )
    r.raise_for_status()
    return r.json()


def verify_id_token(id_token: str, *, expected_nonce: str, jwks: dict | None = None, audience: str | None = None) -> dict:
    """Verify RS256 signature, issuer, audience, expiry, and nonce on a Google ID token."""
    aud = audience or config.GOOGLE_CLIENT_ID
    header = jwt.get_unverified_header(id_token)
    kid = header.get("kid")
    alg = header.get("alg")
    if alg != "RS256":
        raise jwt.InvalidAlgorithmError("Only RS256 Google ID tokens are accepted.")

    keyset = jwks if jwks is not None else fetch_google_jwks()
    jwk_match = next((k for k in keyset.get("keys", []) if k.get("kid") == kid), None)
    if jwk_match is None and jwks is None:
        keyset = fetch_google_jwks(force=True)
        jwk_match = next((k for k in keyset.get("keys", []) if k.get("kid") == kid), None)
    if jwk_match is None:
        raise jwt.InvalidKeyError("Signing key not found in Google JWKS.")

    pub_key = jwt.algorithms.RSAAlgorithm.from_jwk(jwk_match)
    claims = jwt.decode(
        id_token,
        pub_key,
        algorithms=["RS256"],
        audience=aud,
        options={"require": ["exp", "iat", "sub", "email"]},
    )
    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise jwt.InvalidIssuerError("Invalid Google token issuer.")
    if not expected_nonce or claims.get("nonce") != expected_nonce:
        raise jwt.InvalidTokenError("Google OAuth nonce mismatch.")
    if not claims.get("email_verified"):
        raise jwt.InvalidTokenError("Google account email is not verified.")
    return claims

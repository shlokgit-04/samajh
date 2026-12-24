"""Authentication and authorisation.

- register / login / logout with httpOnly SameSite=Strict cookie sessions
- get_current_user and require_admin dependencies
- profile update, data export, full account deletion
Rate-limited per IP; every auth attempt is recorded in security_log (email +
action + IP only, never passwords).
"""
import re
import secrets
import time

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field

from . import config, mailer, oauth_google, otp_service, security, store
from .schemas import LoginRequest, PasswordChange, ProfileUpdate, RegisterRequest

router = APIRouter(prefix="/api/auth", tags=["auth"])

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class OtpVerifyBody(BaseModel):
    code: str = Field(min_length=4, max_length=12)


class LoginOtpRequestBody(BaseModel):
    email: str = Field(min_length=3, max_length=200)


class LoginOtpVerifyBody(BaseModel):
    email: str = Field(min_length=3, max_length=200)
    code: str = Field(min_length=4, max_length=12)


def _is_admin_eligible(user) -> bool:
    if not user:
        return False
    if bool(user.get("is_admin")):
        return True
    # Strict security rule: ADMIN_EMAILS allowlist NEVER grants admin without verified email!
    return bool(user.get("email_verified")) and (user["email"].lower() in config.ADMIN_EMAILS)


def _is_admin_user(user) -> bool:
    if not user:
        return False
    if bool(user.get("is_admin")):
        return True
    if not bool(user.get("email_verified")):
        return False
    if user["email"].lower() not in config.ADMIN_EMAILS:
        return False
    # Mandatory additional email OTP step-up verification for allowlisted admins!
    return int(user.get("admin_verified_until") or 0) > int(time.time())


def _public_user(user):
    eligible = _is_admin_eligible(user)
    is_admin = _is_admin_user(user)
    return {
        "id": user["id"],
        "email": user["email"],
        "name": user["name"],
        "role": user["role"],
        "role_name": config.ROLE_NAMES.get(user["role"], user["role"]),
        "lang": user["lang"],
        "area": user["area"],
        "phone": user["phone"],
        "created_at": user["created_at"],
        "consented": bool(user.get("consented_at")),
        "ai_consent": bool(user.get("ai_consent")),
        "email_verified": bool(user.get("email_verified")),
        "auth_provider": user.get("auth_provider") or "password",
        "admin_eligible": eligible,
        "admin_otp_required": bool(eligible and not is_admin),
        "is_admin": is_admin,
    }


def _is_secure_request(request: Request | None = None) -> bool:
    import os as _os

    if config.COOKIE_SECURE or config.IS_PRODUCTION:
        return True
    if any(_os.environ.get(k) for k in ("RENDER", "RAILWAY_ENVIRONMENT", "FLY_APP_NAME", "DYNO")):
        return True
    if request is not None:
        if request.url.scheme == "https":
            return True
        if config.TRUST_PROXY_HEADERS and request.headers.get("x-forwarded-proto", "").lower() == "https":
            return True
    return False


def _set_session_cookie(response, token, request: Request | None = None):
    response.set_cookie(
        key=config.COOKIE_NAME,
        value=token,
        max_age=config.ACCESS_TOKEN_DAYS * 86400,
        httponly=True,
        samesite="strict",
        secure=_is_secure_request(request),
        path="/",
    )


def _clear_session_cookie(response, request: Request | None = None):
    response.delete_cookie(
        config.COOKIE_NAME,
        path="/",
        httponly=True,
        samesite="strict",
        secure=_is_secure_request(request),
    )


def _extract_token(request: Request) -> str | None:
    token = request.cookies.get(config.COOKIE_NAME)
    if not token:
        auth = request.headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
    return token


def get_current_user(request: Request):
    """Resolve the signed-in user from cookie/Bearer, enforcing revocation and token_version."""
    token = _extract_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Please sign in to use this feature.")
    payload = security.decode_token(token)
    if not payload:
        raise HTTPException(status_code=401, detail="Your session has expired. Please sign in again.")
    jti = payload.get("jti")
    if jti and store.is_token_revoked(jti):
        raise HTTPException(status_code=401, detail="This session has been signed out. Please sign in again.")
    user = store.get_user(int(payload["sub"]))
    if not user:
        raise HTTPException(status_code=401, detail="This account no longer exists.")
    if int(payload.get("ver", 0)) != int(user.get("token_version") or 0):
        raise HTTPException(status_code=401, detail="Your session was invalidated. Please sign in again.")
    return user


def optional_user(request: Request):
    """Same as get_current_user but returns None instead of raising."""
    try:
        return get_current_user(request)
    except HTTPException:
        return None


def require_admin(user=Depends(get_current_user)):
    if not _is_admin_user(user):
        raise HTTPException(status_code=403, detail="This action needs an administrator account.")
    return user


def _guard(request, bucket="auth"):
    ip = security.client_ip(request)
    if not security.rate_limiter.allow(bucket, ip):
        raise HTTPException(status_code=429, detail="Too many attempts. Please wait a few minutes and try again.")
    if not security.check_origin(request):
        raise HTTPException(status_code=403, detail="Request blocked (origin check failed).")
    return ip


@router.post("/register")
async def register(req: RegisterRequest, request: Request, response: Response):
    ip = _guard(request)
    email = req.email.lower().strip()
    if not EMAIL_RE.match(email):
        raise HTTPException(status_code=400, detail="That email address does not look right.")
    if len(req.password) < 8:
        raise HTTPException(status_code=400, detail="Use a password of at least 8 characters.")
    if req.role not in config.SUPPORTED_ROLES:
        raise HTTPException(status_code=400, detail="Unknown occupation selected.")
    if req.lang not in config.SUPPORTED_LANGS:
        raise HTTPException(status_code=400, detail="Unknown language selected.")
    if not req.consent:
        raise HTTPException(status_code=400, detail="Please accept the privacy note to create an account.")
    if store.get_user_by_email(email):
        store.log_security(email, "register_duplicate", ip)
        raise HTTPException(status_code=409, detail="An account with this email already exists. Sign in instead.")

    user_id = store.create_user(
        email=email,
        name=req.name.strip(),
        password_hash=security.hash_password(req.password),
        role=req.role,
        lang=req.lang,
        area=req.area,
        phone=req.phone,
        consented=True,
    )
    store.log_security(email, "register_ok", ip)
    token = security.create_token(user_id, req.role, token_version=0)
    _set_session_cookie(response, token, request)
    user = store.get_user(user_id)
    return {"user": _public_user(user), "langs": list(config.SUPPORTED_LANGS)}


@router.post("/login")
async def login(req: LoginRequest, request: Request, response: Response):
    ip = _guard(request)
    email = req.email.lower().strip()
    user = store.get_user_by_email(email)
    if not user or not security.verify_password(req.password, user["password_hash"]):
        store.log_security(email, "login_failed", ip)
        raise HTTPException(status_code=401, detail="Email or password is incorrect.")
    store.log_security(email, "login_ok", ip)
    token = security.create_token(user["id"], user["role"], token_version=user.get("token_version") or 0)
    _set_session_cookie(response, token, request)
    return {"user": _public_user(user)}


@router.post("/logout")
async def logout(request: Request, response: Response):
    _guard(request)
    tokens_to_revoke = set()
    cookie_tok = request.cookies.get(config.COOKIE_NAME)
    if cookie_tok:
        tokens_to_revoke.add(cookie_tok)
    auth_hdr = request.headers.get("authorization", "")
    if auth_hdr.lower().startswith("bearer "):
        bearer_tok = auth_hdr[7:].strip()
        if bearer_tok:
            tokens_to_revoke.add(bearer_tok)
    for tok in tokens_to_revoke:
        payload = security.decode_token(tok)
        if payload and payload.get("jti"):
            store.revoke_token(payload["jti"], payload.get("exp", 0))
            bm = getattr(request.app.state, "browser_manager", None)
            if bm is not None:
                try:
                    bm.close_user_sessions(int(payload["sub"]))
                except Exception:  # noqa: BLE001
                    pass
    _clear_session_cookie(response, request)
    return {"ok": True}


# ---------------------------------------------------------------- Auth providers, Email OTP, Google OAuth & Admin 2FA

@router.get("/providers")
async def auth_providers():
    """Public capability discovery for UI login controls (exposes zero secrets)."""
    return {
        "password": True,
        "google_oauth": oauth_google.is_configured(),
        "email_otp": mailer.is_configured(),
        "mail_provider": mailer.provider_name(),
        "admin_stepup_required": True,
    }


@router.get("/google/start")
async def google_oauth_start(request: Request, return_to: str = Query(default="/", max_length=120)):
    if not oauth_google.is_configured():
        raise HTTPException(
            status_code=503,
            detail="Google Sign-In is not configured on this server yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
        )
    safe_return = return_to if return_to.startswith("/") and not return_to.startswith("//") else "/"
    redirect_uri = config.GOOGLE_REDIRECT_URI or str(request.url_for("google_oauth_callback"))
    state = secrets.token_urlsafe(24)
    nonce = secrets.token_urlsafe(24)
    verifier, challenge = oauth_google.make_pkce_pair()
    store.save_oauth_state(state, nonce, verifier, redirect_uri, return_to=safe_return)
    url = oauth_google.build_authorization_url(
        redirect_uri=redirect_uri, state=state, nonce=nonce, code_challenge=challenge
    )
    return RedirectResponse(url=url, status_code=302)


@router.get("/google/callback", name="google_oauth_callback")
async def google_oauth_callback(
    request: Request,
    code: str = Query(default=""),
    state: str = Query(default=""),
    error: str = Query(default=""),
):
    ip = security.client_ip(request)
    if error or not code or not state:
        raise HTTPException(status_code=400, detail="Google sign-in was cancelled or incomplete.")
    saved = store.consume_oauth_state(state)
    if not saved:
        store.log_security("", "google_oauth_invalid_state", ip)
        raise HTTPException(status_code=400, detail="Sign-in session expired or invalid. Please try again.")
    try:
        tokens = oauth_google.exchange_code_for_tokens(
            code=code, redirect_uri=saved["redirect_uri"], code_verifier=saved["code_verifier"]
        )
        claims = oauth_google.verify_id_token(tokens.get("id_token", ""), expected_nonce=saved["nonce"])
    except Exception:  # noqa: BLE001
        store.log_security("", "google_oauth_verify_failed", ip)
        raise HTTPException(status_code=401, detail="Could not verify your Google account identity.")

    email = str(claims.get("email") or "").lower().strip()
    sub = str(claims.get("sub") or "")
    display_name = str(claims.get("name") or email.split("@")[0])[:120]

    user = store.get_user_by_email(email)
    if user:
        if user.get("google_sub") and user["google_sub"] != sub:
            store.log_security(email, "google_sub_mismatch", ip)
            raise HTTPException(status_code=403, detail="This email is already linked to a different Google account.")
        store.update_user(user["id"], email_verified=1, google_sub=sub, auth_provider=user.get("auth_provider") or "google")
        user = store.get_user(user["id"])
    else:
        rand_pw = security.hash_password(secrets.token_urlsafe(32))
        uid = store.create_user(
            email=email, name=display_name, password_hash=rand_pw,
            role="citizen", lang="en", consented=True,
        )
        store.update_user(uid, email_verified=1, google_sub=sub, auth_provider="google")
        user = store.get_user(uid)

    store.log_security(email, "google_login_ok", ip)
    token = security.create_token(user["id"], user["role"], token_version=user.get("token_version") or 0)
    resp = RedirectResponse(url=saved["return_to"] or "/", status_code=302)
    _set_session_cookie(resp, token, request)
    return resp


@router.post("/otp/send")
async def send_email_verify_otp(request: Request, user=Depends(get_current_user)):
    ip = _guard(request)
    try:
        res = otp_service.issue_and_send_otp(
            user_id=user["id"], email=user["email"], purpose="verify_email", lang=user.get("lang") or "en"
        )
        store.log_security(user["email"], "email_otp_sent", ip)
        return res
    except mailer.MailerNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except mailer.MailDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/otp/verify")
async def verify_email_otp(req: OtpVerifyBody, request: Request, user=Depends(get_current_user)):
    ip = _guard(request)
    ok, reason, _row = otp_service.verify_otp(email=user["email"], purpose="verify_email", code=req.code)
    if not ok:
        store.log_security(user["email"], f"email_otp_failed:{reason}", ip)
        raise HTTPException(status_code=400, detail="Verification code is invalid or expired. Request a new code.")
    store.update_user(user["id"], email_verified=1)
    store.log_security(user["email"], "email_verified_ok", ip)
    return {"ok": True, "user": _public_user(store.get_user(user["id"]))}


@router.post("/login-otp/send")
async def send_login_otp(req: LoginOtpRequestBody, request: Request):
    ip = _guard(request)
    email = req.email.lower().strip()
    user = store.get_user_by_email(email)
    # Prevent user enumeration: return uniform response when account is absent.
    if not mailer.is_configured():
        raise HTTPException(
            status_code=503,
            detail="Email OTP delivery is not configured yet (set RESEND_API_KEY or SMTP_HOST and EMAIL_FROM).",
        )
    if user:
        try:
            otp_service.issue_and_send_otp(
                user_id=user["id"], email=email, purpose="login_otp", lang=user.get("lang") or "en"
            )
            store.log_security(email, "login_otp_sent", ip)
        except ValueError:
            pass
        except mailer.MailDeliveryError as exc:
            raise HTTPException(status_code=502, detail=str(exc))
    return {"sent": True, "message": "If an account exists for this email, a 6-digit sign-in code was sent."}


@router.post("/login-otp/verify")
async def verify_login_otp(req: LoginOtpVerifyBody, request: Request, response: Response):
    ip = _guard(request)
    email = req.email.lower().strip()
    ok, reason, _row = otp_service.verify_otp(email=email, purpose="login_otp", code=req.code)
    if not ok:
        store.log_security(email, f"login_otp_failed:{reason}", ip)
        raise HTTPException(status_code=401, detail="Sign-in code is invalid or expired.")
    user = store.get_user_by_email(email)
    if not user:
        raise HTTPException(status_code=401, detail="Account not found.")
    store.update_user(user["id"], email_verified=1)
    user = store.get_user(user["id"])
    store.log_security(email, "login_otp_ok", ip)
    token = security.create_token(user["id"], user["role"], token_version=user.get("token_version") or 0)
    _set_session_cookie(response, token, request)
    return {"user": _public_user(user)}


@router.post("/admin/otp/send")
async def send_admin_stepup_otp(request: Request, user=Depends(get_current_user)):
    ip = _guard(request, bucket="admin")
    if not bool(user.get("email_verified")):
        raise HTTPException(status_code=403, detail="Verify your email address before requesting admin access.")
    if user["email"].lower() not in config.ADMIN_EMAILS and not bool(user.get("is_admin")):
        store.log_security(user["email"], "admin_otp_denied_not_allowlisted", ip)
        raise HTTPException(status_code=403, detail="This account is not authorized for administrator access.")
    try:
        res = otp_service.issue_and_send_otp(
            user_id=user["id"], email=user["email"], purpose="admin_stepup", lang=user.get("lang") or "en"
        )
        store.log_security(user["email"], "admin_otp_sent", ip)
        return res
    except mailer.MailerNotConfigured as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except mailer.MailDeliveryError as exc:
        raise HTTPException(status_code=502, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=429, detail=str(exc))


@router.post("/admin/otp/verify")
async def verify_admin_stepup_otp(req: OtpVerifyBody, request: Request, user=Depends(get_current_user)):
    ip = _guard(request, bucket="admin")
    if not bool(user.get("email_verified")):
        raise HTTPException(status_code=403, detail="Verify your email address first.")
    if user["email"].lower() not in config.ADMIN_EMAILS and not bool(user.get("is_admin")):
        store.log_security(user["email"], "admin_verify_denied", ip)
        raise HTTPException(status_code=403, detail="This account is not authorized for administrator access.")
    ok, reason, _row = otp_service.verify_otp(email=user["email"], purpose="admin_stepup", code=req.code)
    if not ok:
        store.log_security(user["email"], f"admin_otp_failed:{reason}", ip)
        raise HTTPException(status_code=403, detail="Admin verification code is invalid or expired.")
    until = int(time.time()) + config.ADMIN_OTP_TTL_SECONDS
    store.update_user(user["id"], admin_verified_until=until)
    store.log_admin_audit(user["id"], user["email"], "admin_stepup_verified", user["email"], ip)
    return {"ok": True, "admin_verified_until": until, "user": _public_user(store.get_user(user["id"]))}


@router.get("/me")
async def me(user=Depends(get_current_user)):
    data = _public_user(user)
    data["scans"] = store.count_scans(user["id"])
    data["applications"] = len(store.list_applications(user["id"]))
    data["retention_days"] = config.SCAN_RETENTION_DAYS
    data["encrypted"] = True
    return data


@router.patch("/me")
async def update_me(req: ProfileUpdate, request: Request, user=Depends(get_current_user)):
    _guard(request)
    fields = req.model_dump(exclude_none=True)
    if "role" in fields and fields["role"] not in config.SUPPORTED_ROLES:
        raise HTTPException(status_code=400, detail="Unknown occupation selected.")
    if "lang" in fields and fields["lang"] not in config.SUPPORTED_LANGS:
        raise HTTPException(status_code=400, detail="Unknown language selected.")
    if "ai_consent" in fields:
        fields["ai_consent"] = 1 if fields["ai_consent"] else 0
    store.update_user(user["id"], **fields)
    return _public_user(store.get_user(user["id"]))


@router.post("/password")
async def change_password(req: PasswordChange, request: Request, response: Response, user=Depends(get_current_user)):
    _guard(request)
    if not security.verify_password(req.current_password, user["password_hash"]):
        store.log_security(user["email"], "password_change_failed", security.client_ip(request))
        raise HTTPException(status_code=401, detail="Current password is incorrect.")
    if len(req.new_password) < 8:
        raise HTTPException(status_code=400, detail="Use a new password of at least 8 characters.")
    store.update_user(user["id"], password_hash=security.hash_password(req.new_password))
    store.bump_token_version(user["id"])
    fresh_user = store.get_user(user["id"])
    new_token = security.create_token(
        fresh_user["id"], fresh_user["role"], token_version=fresh_user.get("token_version") or 0
    )
    _set_session_cookie(response, new_token, request)
    store.log_security(user["email"], "password_changed", security.client_ip(request))
    return {"ok": True}


@router.post("/admin-bootstrap")
async def admin_bootstrap(request: Request, user=Depends(get_current_user)):
    """One-time admin promotion using server-configured ADMIN_BOOTSTRAP_TOKEN."""
    ip = _guard(request, bucket="admin")
    if not config.ADMIN_BOOTSTRAP_TOKEN:
        raise HTTPException(status_code=404, detail="Admin bootstrap is not enabled on this server.")
    body = await request.json()
    supplied = str(body.get("token") or "")
    if not security.constant_time_eq(supplied, config.ADMIN_BOOTSTRAP_TOKEN):
        store.log_security(user["email"], "admin_bootstrap_failed", ip)
        raise HTTPException(status_code=403, detail="Invalid bootstrap token.")
    store.update_user(user["id"], is_admin=1)
    store.log_admin_audit(user["id"], user["email"], "admin_bootstrap_ok", user["email"], ip)
    return {"ok": True, "is_admin": True}


@router.get("/export")
async def export_data(request: Request, user=Depends(get_current_user)):
    """Right of access: decrypted export of user-owned data (never raw blobs or server secrets)."""
    import json as _json

    _guard(request)
    raw = store.export_user_data(user["id"])
    uid = user["id"]

    # Decrypt user-owned encrypted metadata columns safely and drop raw ciphertext bytes.
    scans_out = []
    for s in raw.get("scans", []):
        item = {k: v for k, v in s.items() if not k.endswith("_enc")}
        for col, out_key in (("label_enc", "label_info"), ("description_enc", "description"), ("metadata_enc", "extracted_metadata")):
            b = s.get(col)
            if b:
                dec = security.safe_decrypt(uid, b)
                if dec:
                    try:
                        item[out_key] = _json.loads(dec.decode("utf-8"))
                    except (ValueError, UnicodeDecodeError):
                        item[out_key] = dec.decode("utf-8", errors="replace")
        scans_out.append(item)
    raw["scans"] = scans_out

    convs_out = []
    for c in raw.get("conversations", []):
        dec_title = security.safe_decrypt(uid, c.get("title_enc") or b"")
        convs_out.append({
            "id": c["id"],
            "title": dec_title.decode("utf-8", errors="replace") if dec_title else "Conversation",
            "lang": c.get("lang"),
            "pinned": bool(c.get("pinned")),
            "created_at": c.get("created_at"),
            "updated_at": c.get("updated_at"),
        })
    raw["conversations"] = convs_out

    msgs_out = []
    for m in raw.get("messages", []):
        dec_content = security.safe_decrypt(uid, m.get("content_enc") or b"")
        msgs_out.append({
            "id": m["id"],
            "conversation_id": m["conversation_id"],
            "role": m["role"],
            "content": dec_content.decode("utf-8", errors="replace") if dec_content else "",
            "created_at": m.get("created_at"),
        })
    raw["messages"] = msgs_out

    payload = JSONResponse(content=raw)
    payload.headers["Content-Disposition"] = f'attachment; filename="samajh-data-{uid}.json"'
    return payload


@router.delete("/me")
async def delete_account(request: Request, response: Response, user=Depends(get_current_user)):
    """Right to erasure: delete the account, browser sessions, chats, and every Vault file immediately."""
    _guard(request)
    bm = getattr(request.app.state, "browser_manager", None)
    if bm is not None:
        try:
            bm.close_user_sessions(user["id"])
        except Exception:  # noqa: BLE001
            pass
    store.delete_user(user["id"])
    store.log_security(user["email"], "account_deleted", security.client_ip(request))
    _clear_session_cookie(response, request)
    return {"ok": True, "message": "Your account and all stored data have been deleted."}

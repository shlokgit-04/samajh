"""Deterministic backend permission engine for Sarthi agent actions.

Design invariant:
  AI proposes actions -> PermissionEngine authorizes/denies -> BrowserExecutor performs.

Prompt-injection defense is enforced HERE in deterministic code, NOT merely in a
system prompt. Untrusted page content can never grant permissions, access other
users' tabs, trigger arbitrary JavaScript, exfiltrate profile/Vault data, bypass
CAPTCHA/OTP/MFA/password/payment blocks, or submit forms without explicit single-use
user approval pinned to (user_id, task_id, tab_id, expected_origin).
"""
from __future__ import annotations

import secrets
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Literal, Union

from pydantic import BaseModel, ConfigDict, Field

from . import url_guard

# Allowed structured browser tool actions (NO arbitrary JS execution tool exists).
ActionSource = Literal["user", "llm", "untrusted_page"]
DecisionKind = Literal["allow", "require_approval", "deny"]


class OpenUrlAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["open_url"] = "open_url"
    tab_id: str
    url: str = Field(min_length=1, max_length=2048)
    reason: str = Field(default="", max_length=200)


class CreateTabAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["create_tab"] = "create_tab"
    url: str | None = Field(default=None, max_length=2048)
    reason: str = Field(default="", max_length=200)


class SwitchTabAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["switch_tab"] = "switch_tab"
    tab_id: str
    reason: str = Field(default="", max_length=200)


class CloseTabAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["close_tab"] = "close_tab"
    tab_id: str
    reason: str = Field(default="", max_length=200)


class InspectPageAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["inspect_page"] = "inspect_page"
    tab_id: str
    reason: str = Field(default="", max_length=200)


class InspectFormAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["inspect_form"] = "inspect_form"
    tab_id: str
    reason: str = Field(default="", max_length=200)


class CompareTabsAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["compare_tabs"] = "compare_tabs"
    tab_ids: list[str] = Field(min_length=2, max_length=6)
    reason: str = Field(default="", max_length=200)


class ClickAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["click"] = "click"
    tab_id: str
    expected_origin: str
    ref: int = Field(ge=1, le=200)
    label: str = Field(default="", max_length=120)
    input_type: str = Field(default="", max_length=30)
    name: str = Field(default="", max_length=80)
    reason: str = Field(default="", max_length=200)


class ScrollAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["scroll"] = "scroll"
    tab_id: str
    direction: Literal["up", "down"] = "down"
    amount: int = Field(default=450, ge=100, le=1200)
    reason: str = Field(default="", max_length=200)


class FillFieldAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["fill_field"] = "fill_field"
    tab_id: str
    expected_origin: str
    ref: int = Field(ge=1, le=200)
    label: str = Field(default="", max_length=140)
    input_type: str = Field(default="text", max_length=30)
    name: str = Field(default="", max_length=80)
    autocomplete: str = Field(default="", max_length=60)
    field_id: str = Field(default="", max_length=80)
    source: Literal["profile", "vault", "conversation", "user_edit"] = "user_edit"
    reason: str = Field(default="", max_length=200)


class VerifyFieldsAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["verify_fields"] = "verify_fields"
    tab_id: str
    expected_origin: str
    refs: list[int] = Field(min_length=1, max_length=80)
    reason: str = Field(default="", max_length=200)


class UploadApprovedFileAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["upload_approved_file"] = "upload_approved_file"
    tab_id: str
    expected_origin: str
    ref: int = Field(ge=1, le=200)
    file_label: str = Field(default="", max_length=120)
    reason: str = Field(default="", max_length=200)


class RequestVaultBridgeAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["request_vault_bridge"] = "request_vault_bridge"
    tab_id: str
    destination_origin: str
    document_type_id: str = Field(min_length=1, max_length=64)
    requested_fields: list[str] = Field(min_length=1, max_length=20)
    reason: str = Field(default="", max_length=200)


class AskUserAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    tool: Literal["ask_user"] = "ask_user"
    question: str = Field(min_length=1, max_length=400)


ALLOWED_TOOLS = {
    "open_url",
    "create_tab",
    "switch_tab",
    "close_tab",
    "inspect_page",
    "inspect_form",
    "compare_tabs",
    "click",
    "scroll",
    "fill_field",
    "verify_fields",
    "upload_approved_file",
    "request_vault_bridge",
    "ask_user",
}

FORBIDDEN_TOOL_NAMES = {
    "eval", "exec", "execute_js", "run_js", "evaluate", "javascript",
    "read_cookies", "export_cookies", "dump_vault", "bypass_captcha",
    "auto_submit", "shell", "fetch_internal",
}

ToolAction = Union[
    OpenUrlAction,
    CreateTabAction,
    SwitchTabAction,
    CloseTabAction,
    InspectPageAction,
    InspectFormAction,
    CompareTabsAction,
    ClickAction,
    ScrollAction,
    FillFieldAction,
    VerifyFieldsAction,
    UploadApprovedFileAction,
    RequestVaultBridgeAction,
    AskUserAction,
]


@dataclass
class PermissionContext:
    user_id: int
    session_id: str
    active_tab_id: str
    allowed_tabs: set[str]
    live_origin: str = ""
    allow_profile: bool = False
    allow_vault: bool = False
    ai_consent: bool = False
    allow_http_for_tests: bool = False
    allow_loopback_ports: set[int] = field(default_factory=set)
    source: ActionSource = "user"
    task_id: str = ""
    approved_token_scope: dict[str, Any] | None = None


@dataclass
class PermissionDecision:
    decision: DecisionKind
    code: str
    reason: str
    tool: str
    tab_id: str = ""
    origin: str = ""


@dataclass
class ApprovalToken:
    token: str
    user_id: int
    task_id: str
    tool: str
    tab_id: str
    expected_origin: str
    ref: int | None
    expires_at: float
    used: bool = False


class ApprovalStore:
    """Thread-safe single-use approval token & redacted audit store."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._tokens: dict[str, ApprovalToken] = {}
        self._audit: dict[int, list[dict[str, Any]]] = {}

    def issue(
        self,
        *,
        user_id: int,
        task_id: str,
        tool: str,
        tab_id: str,
        expected_origin: str,
        ref: int | None = None,
        ttl_seconds: int = 180,
    ) -> dict[str, Any]:
        tok = secrets.token_urlsafe(24)
        exp = time.time() + max(15, min(300, ttl_seconds))
        rec = ApprovalToken(
            token=tok,
            user_id=user_id,
            task_id=task_id,
            tool=tool,
            tab_id=tab_id,
            expected_origin=url_guard.extract_origin(expected_origin) or expected_origin,
            ref=ref,
            expires_at=exp,
        )
        with self._lock:
            self._prune_locked()
            self._tokens[tok] = rec
        return {
            "approval_token": tok,
            "tool": tool,
            "tab_id": tab_id,
            "expected_origin": rec.expected_origin,
            "ref": ref,
            "expires_at": int(exp),
            "single_use": True,
        }

    def consume(
        self,
        token: str,
        *,
        user_id: int,
        tool: str,
        tab_id: str,
        expected_origin: str,
        ref: int | None = None,
    ) -> bool:
        norm_origin = url_guard.extract_origin(expected_origin) or expected_origin
        with self._lock:
            self._prune_locked()
            rec = self._tokens.get(token)
            if not rec or rec.used or time.time() > rec.expires_at:
                return False
            if (
                rec.user_id != user_id
                or rec.tool != tool
                or rec.tab_id != tab_id
                or rec.expected_origin != norm_origin
                or rec.ref != ref
            ):
                return False
            rec.used = True
            return True

    def record_audit(
        self,
        user_id: int,
        *,
        task_id: str,
        tool: str,
        tab_id: str,
        origin: str,
        decision: str,
        code: str,
        reason: str,
        source: str,
        field_label: str = "",
    ) -> None:
        """Store redacted audit record (NEVER stores field values, passwords, or keys)."""
        with self._lock:
            bucket = self._audit.setdefault(user_id, [])
            bucket.append({
                "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "task_id": task_id[:40],
                "tool": tool[:40],
                "tab_id": tab_id[:32],
                "origin": origin[:120],
                "field": field_label[:60],
                "decision": decision,
                "code": code[:40],
                "source": source[:20],
                "reason": reason[:200],
            })
            if len(bucket) > 150:
                self._audit[user_id] = bucket[-150:]

    def list_audit(self, user_id: int, limit: int = 60) -> list[dict[str, Any]]:
        with self._lock:
            return list(reversed(self._audit.get(user_id, [])[-max(1, min(150, limit)) :]))

    def _prune_locked(self) -> None:
        now = time.time()
        dead = [k for k, v in self._tokens.items() if v.used or v.expires_at < now]
        for k in dead:
            self._tokens.pop(k, None)


approval_store = ApprovalStore()


def evaluate_raw_proposal(raw: dict[str, Any], ctx: PermissionContext) -> PermissionDecision:
    """Validate an untyped LLM or external tool proposal strictly."""
    tool = str((raw or {}).get("tool") or "").strip().lower()
    if tool in FORBIDDEN_TOOL_NAMES or tool not in ALLOWED_TOOLS:
        dec = PermissionDecision(
            decision="deny",
            code="forbidden_tool",
            reason=f"Tool '{tool or 'unknown'}' is not permitted in Sarthi's sandbox.",
            tool=tool or "unknown",
            tab_id=str((raw or {}).get("tab_id") or ""),
            origin=ctx.live_origin,
        )
        approval_store.record_audit(
            ctx.user_id, task_id=ctx.task_id, tool=dec.tool, tab_id=dec.tab_id,
            origin=dec.origin, decision=dec.decision, code=dec.code, reason=dec.reason, source=ctx.source,
        )
        return dec

    model_map: dict[str, type[BaseModel]] = {
        "open_url": OpenUrlAction,
        "create_tab": CreateTabAction,
        "switch_tab": SwitchTabAction,
        "close_tab": CloseTabAction,
        "inspect_page": InspectPageAction,
        "inspect_form": InspectFormAction,
        "compare_tabs": CompareTabsAction,
        "click": ClickAction,
        "scroll": ScrollAction,
        "fill_field": FillFieldAction,
        "verify_fields": VerifyFieldsAction,
        "upload_approved_file": UploadApprovedFileAction,
        "request_vault_bridge": RequestVaultBridgeAction,
        "ask_user": AskUserAction,
    }
    try:
        action = model_map[tool].model_validate(raw)
    except Exception as exc:  # noqa: BLE001
        dec = PermissionDecision(
            decision="deny",
            code="invalid_schema",
            reason=f"Rejected malformed tool action payload: {str(exc)[:120]}",
            tool=tool,
            tab_id=str((raw or {}).get("tab_id") or ""),
            origin=ctx.live_origin,
        )
        approval_store.record_audit(
            ctx.user_id, task_id=ctx.task_id, tool=tool, tab_id=dec.tab_id,
            origin=dec.origin, decision=dec.decision, code=dec.code, reason=dec.reason, source=ctx.source,
        )
        return dec
    return evaluate_action(action, ctx)


def evaluate_action(action: ToolAction, ctx: PermissionContext) -> PermissionDecision:
    """Deterministic policy evaluator returning allow / require_approval / deny."""
    tool = action.tool
    tab_id = getattr(action, "tab_id", ctx.active_tab_id) or ""
    field_label = getattr(action, "label", "") or ""

    def _emit(kind: DecisionKind, code: str, reason: str, origin: str = "") -> PermissionDecision:
        eff_origin = origin or ctx.live_origin
        approval_store.record_audit(
            ctx.user_id,
            task_id=ctx.task_id,
            tool=tool,
            tab_id=tab_id,
            origin=eff_origin,
            decision=kind,
            code=code,
            reason=reason,
            source=ctx.source,
            field_label=field_label,
        )
        return PermissionDecision(kind, code, reason, tool, tab_id=tab_id, origin=eff_origin)

    # Rule 1: Untrusted website content can NEVER authorize actions.
    if ctx.source == "untrusted_page":
        return _emit("deny", "untrusted_source", "Blocked action originating from untrusted website content.")

    # Rule 2: Explicit tab ownership check for tab-scoped tools.
    if isinstance(action, (OpenUrlAction, SwitchTabAction, CloseTabAction, InspectPageAction, InspectFormAction, ClickAction, ScrollAction, FillFieldAction, VerifyFieldsAction, UploadApprovedFileAction, RequestVaultBridgeAction)):
        if tab_id not in ctx.allowed_tabs:
            return _emit("deny", "invalid_tab", f"Tab '{tab_id}' is not an open authorized tab in this session.")

    if isinstance(action, CompareTabsAction):
        for tid in action.tab_ids:
            if tid not in ctx.allowed_tabs:
                return _emit("deny", "invalid_tab", f"Tab '{tid}' is outside the authorized session tabs.")
        return _emit("allow", "ok", "Read-only comparison of user-opened tabs permitted.")

    if isinstance(action, AskUserAction):
        return _emit("allow", "ok", "Asking user for clarification is permitted.")

    if isinstance(action, (InspectPageAction, InspectFormAction, ScrollAction, SwitchTabAction)):
        return _emit("allow", "ok", f"Safe read/navigation control '{tool}' permitted on authorized tab.")

    if isinstance(action, CloseTabAction):
        if ctx.source == "llm":
            return _emit("require_approval", "tab_close_confirm", "Closing a user tab requires user confirmation.")
        return _emit("allow", "ok", "User-initiated tab close permitted.")

    if isinstance(action, (OpenUrlAction, CreateTabAction)):
        target_url = action.url or ""
        if target_url:
            try:
                url_guard.validate_url(
                    target_url,
                    allow_http=ctx.allow_http_for_tests,
                    check_dns=True,
                    allow_loopback_ports=ctx.allow_loopback_ports,
                )
            except url_guard.UnsafeURLError as exc:
                return _emit("deny", "ssrf_blocked", str(exc), origin=url_guard.extract_origin(target_url))
            target_origin = url_guard.extract_origin(target_url)
            if ctx.source == "llm" and target_origin and ctx.live_origin and target_origin != ctx.live_origin:
                return _emit(
                    "require_approval",
                    "cross_origin_nav",
                    f"Navigating to external origin '{target_origin}' requires explicit user approval.",
                    origin=target_origin,
                )
            return _emit("allow", "ok", "URL passed SSRF & origin policy checks.", origin=target_origin)
        return _emit("allow", "ok", "Opening blank tab permitted.")

    if isinstance(action, FillFieldAction):
        exp = url_guard.extract_origin(action.expected_origin)
        live = url_guard.extract_origin(ctx.live_origin)
        if not exp or (live and exp != live):
            return _emit("deny", "origin_mismatch", f"Origin mismatch (expected {exp}, live {live}).", origin=exp)

        hard = url_guard.is_hard_blocked_field(action.label, action.input_type, action.name, action.autocomplete, action.field_id)
        if hard:
            return _emit("deny", "hard_blocked_field", hard, origin=exp)

        if action.source == "profile" and not ctx.allow_profile:
            return _emit("deny", "profile_not_authorized", "Profile access permission is disabled.", origin=exp)
        if action.source == "vault" and not ctx.allow_vault:
            return _emit("require_approval", "vault_consent_required", "Separate Zero-Knowledge Vault Bridge consent is required.", origin=exp)

        sens = url_guard.detect_sensitive_field(action.label, action.input_type, action.name, action.autocomplete, action.field_id)
        if sens or action.source == "vault" or ctx.source == "llm":
            return _emit("require_approval", "field_approval_required", f"Explicit user approval required before filling '{action.label[:50]}'.", origin=exp)
        return _emit("allow", "ok", "Approved non-sensitive field fill permitted.", origin=exp)

    if isinstance(action, VerifyFieldsAction):
        exp = url_guard.extract_origin(action.expected_origin)
        live = url_guard.extract_origin(ctx.live_origin)
        if not exp or (live and exp != live):
            return _emit("deny", "origin_mismatch", "Verification origin mismatch.", origin=exp)
        return _emit("allow", "ok", "Read-only field verification permitted.", origin=exp)

    if isinstance(action, ClickAction):
        exp = url_guard.extract_origin(action.expected_origin)
        live = url_guard.extract_origin(ctx.live_origin)
        if not exp or (live and exp != live):
            return _emit("deny", "origin_mismatch", "Click origin mismatch.", origin=exp)
        reason = url_guard.detect_sensitive_action(action.label, action.input_type, action.name)
        if reason:
            return _emit("require_approval", "sensitive_action", reason, origin=exp)
        if ctx.source == "llm":
            return _emit("require_approval", "llm_click_confirm", f"Confirm clicking '{action.label[:50]}' on {exp}.", origin=exp)
        return _emit("allow", "ok", "Safe click permitted.", origin=exp)

    if isinstance(action, UploadApprovedFileAction):
        exp = url_guard.extract_origin(action.expected_origin)
        return _emit("require_approval", "upload_approval_required", f"Explicit approval required before uploading '{action.file_label[:50]}' to {exp}.", origin=exp)

    if isinstance(action, RequestVaultBridgeAction):
        if any("*" in f for f in action.requested_fields):
            return _emit("deny", "wildcard_denied", "Wildcard Vault field requests are forbidden.", origin=action.destination_origin)
        # ALWAYS requires explicit separate consent (AI consent != Vault consent!).
        return _emit(
            "require_approval",
            "vault_bridge_consent",
            f"Separate Vault Bridge approval required to share {len(action.requested_fields)} selected field(s) from '{action.document_type_id}' with {action.destination_origin}.",
            origin=url_guard.extract_origin(action.destination_origin),
        )

    return _emit("deny", "unknown_policy", "Action denied by default policy.")

"""Multi-provider AI router with DB-managed encrypted API keys, cooldowns, fallback, and safe telemetry.

Supports:
- Gemini / Gemma via google-genai SDK (primary, existing Samajh integration)
- OpenRouter via OpenAI-compatible HTTP REST using httpx (optional, zero extra SDK)

Security guarantees:
- API keys stored in DB are encrypted at rest with a dedicated HKDF-derived Fernet key.
- Full keys are NEVER returned by any method or written to logs/errors.
- Public trace payloads exclude key_slot and key_last4.
- When zero keys are configured, raises NoKeysConfigured cleanly so non-AI features work.
"""
from __future__ import annotations

import json
import re
import threading
import time
from typing import Any, Callable, Iterator

import httpx

from . import config, security, store
from .gemini_client import (
    COOLDOWN_SECONDS,
    NoKeysConfigured,
    PoolExhausted,
    classify_error,
    extract_json,
)

SUPPORTED_PROVIDERS = ("gemini", "openrouter")
DEFAULT_OPENROUTER_MODEL = "google/gemma-3-27b-it:free"
DEFAULT_OPENROUTER_FALLBACK = "meta-llama/llama-3.3-70b-instruct:free"
OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions"

_KEY_SCRUB_RE = re.compile(r"(AIza[0-9A-Za-z\-_]{20,}|sk-or-v1-[0-9A-Za-z]{20,}|sk-[0-9A-Za-z\-_]{20,})")


def scrub_secret_text(text: str, known_key: str = "") -> str:
    """Remove any accidental API key strings from error messages."""
    out = str(text or "")
    if known_key and len(known_key) >= 8:
        out = out.replace(known_key, "[REDACTED]")
    out = _KEY_SCRUB_RE.sub("[REDACTED]", out)
    return out[:240]


def mask_api_key(key: str) -> str:
    k = (key or "").strip()
    if len(k) <= 4:
        return "••••"
    return f"••••{k[-4:]}"


def _admin_fernet():
    from cryptography.fernet import Fernet

    return Fernet(security.derive_key("samajh:admin:apikeys:v1"))


def encrypt_api_key(plaintext: str) -> bytes:
    return _admin_fernet().encrypt(plaintext.strip().encode("utf-8"))


def decrypt_api_key(token: bytes) -> str | None:
    try:
        return _admin_fernet().decrypt(token).decode("utf-8")
    except Exception:  # noqa: BLE001
        return None


def _default_ai_config() -> dict[str, Any]:
    return {
        "preferred_provider": "gemini",
        "primary_model": config.GEMMA_MODEL,
        "fallback_model": config.GEMMA_FALLBACK_MODEL,
        "openrouter_model": DEFAULT_OPENROUTER_MODEL,
        "openrouter_fallback_model": DEFAULT_OPENROUTER_FALLBACK,
        "timeout_seconds": 18,
        "max_outer_retries": 2,
    }


def get_ai_config() -> dict[str, Any]:
    base = _default_ai_config()
    saved = store.get_ai_config() if hasattr(store, "get_ai_config") else None
    if isinstance(saved, dict):
        for k in base:
            if k in saved and saved[k] not in (None, ""):
                base[k] = saved[k]
    return base


class AIRouter:
    """Thread-safe provider router wrapping DB-managed encrypted keys and env keys."""

    def __init__(self, initial_gemini_keys: list[str] | None = None):
        self._lock = threading.Lock()
        self._env_gemini_keys = list(initial_gemini_keys) if initial_gemini_keys is not None else list(config.GEMINI_API_KEYS)
        self._env_openrouter_keys = [
            k.strip() for k in (getattr(config, "OPENROUTER_API_KEYS", []) or []) if k.strip()
        ]
        # Runtime health keyed by stable key_ref ("db:<id>" or "env:<provider>:<idx>")
        self._cooldown_until: dict[str, float] = {}
        self._disabled_refs: set[str] = set()
        self._stats: dict[str, dict[str, Any]] = {}
        self._errors: list[dict[str, Any]] = []
        self._cursor = 0
        self._genai_clients: dict[str, Any] = {}
        # Compatibility shim for legacy callers expecting .pool.snapshot()
        self.pool = self

    def snapshot(self) -> dict[str, int]:
        """Aggregate counts safe for public /api/health (never exposes keys or last4)."""
        entries = self._load_entries()
        now = time.time()
        with self._lock:
            total = len(entries)
            disabled = sum(1 for e in entries if e["ref"] in self._disabled_refs or not e["enabled"] or not e.get("shared_enabled", True))
            cooling = sum(
                1 for e in entries
                if e["enabled"] and e.get("shared_enabled", True) and e["ref"] not in self._disabled_refs and self._cooldown_until.get(e["ref"], 0) > now
            )
            active = max(0, total - disabled)
        return {"total": total, "active": active, "disabled": disabled, "cooling": cooling}

    def has_keys(self) -> bool:
        return self.snapshot()["active"] > 0

    def _load_entries(self) -> list[dict[str, Any]]:
        entries: list[dict[str, Any]] = []
        if hasattr(store, "list_ai_keys"):
            for row in store.list_ai_keys(include_blob=True):
                # Enforce explicit admin sharing opt-in: newly added keys do NOT auto-expose across services.
                shared = bool(row.get("shared_enabled"))
                if not row.get("enabled") or not shared:
                    entries.append({
                        "ref": f"db:{row['id']}",
                        "id": row["id"],
                        "provider": row["provider"],
                        "label": row.get("label") or "",
                        "key": "",
                        "masked": row.get("masked") or "••••",
                        "source": "admin_db",
                        "enabled": bool(row.get("enabled")),
                        "shared_enabled": shared,
                    })
                    continue
                dec = decrypt_api_key(row["key_enc"]) if row.get("key_enc") else None
                if dec:
                    entries.append({
                        "ref": f"db:{row['id']}",
                        "id": row["id"],
                        "provider": row["provider"],
                        "label": row.get("label") or "",
                        "key": dec,
                        "masked": row.get("masked") or mask_api_key(dec),
                        "source": "admin_db",
                        "enabled": True,
                        "shared_enabled": True,
                    })
        for i, k in enumerate(self._env_gemini_keys):
            entries.append({
                "ref": f"env:gemini:{i}",
                "id": None,
                "provider": "gemini",
                "label": f"Env Gemini #{i + 1}",
                "key": k,
                "masked": mask_api_key(k),
                "source": "env",
                "enabled": True,
                "shared_enabled": True,
            })
        for i, k in enumerate(self._env_openrouter_keys):
            entries.append({
                "ref": f"env:openrouter:{i}",
                "id": None,
                "provider": "openrouter",
                "label": f"Env OpenRouter #{i + 1}",
                "key": k,
                "masked": mask_api_key(k),
                "source": "env",
                "enabled": True,
                "shared_enabled": True,
            })
        return entries

    def reset_key_health(self, ref: str) -> None:
        with self._lock:
            self._disabled_refs.discard(ref)
            self._cooldown_until.pop(ref, None)

    def admin_status(self) -> dict[str, Any]:
        """Admin-only view of key status (masked), model config, recent errors, and usage stats."""
        entries = self._load_entries()
        now = time.time()
        with self._lock:
            keys_out = []
            for e in entries:
                ref = e["ref"]
                cool_rem = max(0, int(self._cooldown_until.get(ref, 0) - now))
                st = dict(self._stats.get(ref, {"requests": 0, "ok": 0, "errors": 0, "last_latency_ms": None, "last_error": None}))
                status = "disabled" if (not e["enabled"] or ref in self._disabled_refs) else ("cooldown" if cool_rem > 0 else "active")
                keys_out.append({
                    "ref": ref,
                    "id": e["id"],
                    "provider": e["provider"],
                    "label": e["label"],
                    "masked": e["masked"],
                    "source": e["source"],
                    "enabled": e["enabled"],
                    "shared_enabled": bool(e.get("shared_enabled", False)),
                    "status": "private_unshared" if (e["enabled"] and not e.get("shared_enabled", True)) else status,
                    "cooldown_seconds": cool_rem,
                    "stats": st,
                })
            recent_errors = list(self._errors[-25:])
        return {
            "config": get_ai_config(),
            "keys": keys_out,
            "summary": self.snapshot(),
            "recent_errors": recent_errors,
        }

    def _record_ok(self, ref: str, latency_ms: int) -> None:
        with self._lock:
            st = self._stats.setdefault(ref, {"requests": 0, "ok": 0, "errors": 0, "last_latency_ms": None, "last_error": None})
            st["requests"] += 1
            st["ok"] += 1
            st["last_latency_ms"] = latency_ms
            st["last_error"] = None
            self._cursor = (self._cursor + 1) % 10000

    def _record_err(self, ref: str, provider: str, model: str, kind: str, msg: str, key: str) -> None:
        safe = scrub_secret_text(msg, known_key=key)
        with self._lock:
            st = self._stats.setdefault(ref, {"requests": 0, "ok": 0, "errors": 0, "last_latency_ms": None, "last_error": None})
            st["requests"] += 1
            st["errors"] += 1
            st["last_error"] = safe
            if kind == "rate_limit":
                self._cooldown_until[ref] = time.time() + COOLDOWN_SECONDS
            elif kind == "invalid_key":
                self._disabled_refs.add(ref)
            self._errors.append({
                "at": store.now_iso(),
                "provider": provider,
                "model": model,
                "kind": kind,
                "message": safe,
            })
            if len(self._errors) > 100:
                self._errors = self._errors[-100:]

    def _genai_client(self, key: str, timeout_seconds: int):
        from google import genai
        from google.genai import types

        cache_key = f"{hash(key)}:{timeout_seconds}"
        with self._lock:
            c = self._genai_clients.get(cache_key)
            if c is None:
                c = genai.Client(
                    api_key=key,
                    http_options=types.HttpOptions(timeout=max(5, int(timeout_seconds)) * 1000),
                )
                self._genai_clients[cache_key] = c
            return c

    def _call_gemini(self, key: str, model: str, contents: list[Any], system: str | None, timeout_seconds: int) -> str:
        client = self._genai_client(key, timeout_seconds)
        payload = list(contents)
        if system:
            payload = ["[INSTRUCTIONS]\n" + system + "\n\nFollow the instructions above exactly.\n"] + payload
        result = client.models.generate_content(model=model, contents=payload)
        try:
            return result.text or ""
        except Exception:  # noqa: BLE001
            return ""

    def _call_openrouter(self, key: str, model: str, contents: list[Any], system: str | None, timeout_seconds: int) -> str:
        import base64

        content_parts: list[dict[str, Any]] = []
        for item in contents:
            if isinstance(item, str):
                content_parts.append({"type": "text", "text": item})
            elif hasattr(item, "inline_data") and item.inline_data is not None:
                raw = item.inline_data.data or b""
                mime = item.inline_data.mime_type or "image/jpeg"
                b64 = base64.b64encode(raw).decode("ascii")
                content_parts.append({"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}})
        messages: list[dict[str, Any]] = []
        if system:
            messages.append({"role": "system", "content": system})
        messages.append({"role": "user", "content": content_parts if any(p["type"] == "image_url" for p in content_parts) else "\n\n".join(p["text"] for p in content_parts)})

        with httpx.Client(timeout=max(5, int(timeout_seconds))) as hc:
            resp = hc.post(
                OPENROUTER_CHAT_URL,
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "X-Title": "Samajh"},
                json={"model": model, "messages": messages, "temperature": 0.2},
            )
            if resp.status_code >= 400:
                err = Exception(f"OpenRouter HTTP {resp.status_code}: {resp.text[:200]}")
                err.code = resp.status_code  # type: ignore[attr-defined]
                raise err
            data = resp.json()
        choices = data.get("choices") or []
        if not choices:
            return ""
        return str((choices[0].get("message") or {}).get("content") or "")

    def _stream_openrouter(self, key: str, model: str, contents: list[Any], system: str | None, timeout_seconds: int) -> Iterator[str]:
        messages: list[dict[str, Any]] = []
        if system:
            messages.append({"role": "system", "content": system})
        text_body = "\n\n".join(item for item in contents if isinstance(item, str))
        messages.append({"role": "user", "content": text_body})
        with httpx.Client(timeout=max(10, int(timeout_seconds))) as hc:
            with hc.stream(
                "POST",
                OPENROUTER_CHAT_URL,
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json", "X-Title": "Samajh"},
                json={"model": model, "messages": messages, "temperature": 0.2, "stream": True},
            ) as resp:
                if resp.status_code >= 400:
                    err = Exception(f"OpenRouter HTTP {resp.status_code}")
                    err.code = resp.status_code  # type: ignore[attr-defined]
                    raise err
                for line in resp.iter_lines():
                    if not line or not line.startswith("data:"):
                        continue
                    payload = line[5:].strip()
                    if payload == "[DONE]":
                        break
                    try:
                        chunk = json.loads(payload)
                    except json.JSONDecodeError:
                        continue
                    delta = ((chunk.get("choices") or [{}])[0].get("delta") or {}).get("content")
                    if delta:
                        yield str(delta)

    def _candidate_attempts(self) -> list[tuple[dict[str, Any], str]]:
        cfg = get_ai_config()
        entries = [e for e in self._load_entries() if e["enabled"] and e["key"]]
        if not entries:
            raise NoKeysConfigured("No AI API keys are configured. Add a Gemini or OpenRouter key in the Admin panel or environment.")

        pref = cfg["preferred_provider"]
        provider_order = [pref] + [p for p in SUPPORTED_PROVIDERS if p != pref]
        attempts: list[tuple[dict[str, Any], str]] = []
        now = time.time()

        with self._lock:
            cursor = self._cursor

        for provider in provider_order:
            p_entries = [e for e in entries if e["provider"] == provider]
            if not p_entries:
                continue
            models = (
                list(dict.fromkeys([cfg["primary_model"], cfg["fallback_model"]]))
                if provider == "gemini"
                else list(dict.fromkeys([cfg["openrouter_model"], cfg["openrouter_fallback_model"]]))
            )
            n = len(p_entries)
            ordered = [p_entries[(cursor + step) % n] for step in range(n)]
            for pass_no, model in enumerate(models):
                for e in ordered:
                    with self._lock:
                        if e["ref"] in self._disabled_refs:
                            continue
                        if pass_no == 0 and self._cooldown_until.get(e["ref"], 0) > now:
                            continue
                    attempts.append((e, model))
        return attempts

    def call(self, contents: list[Any], system: str | None = None, *, public_trace: bool = True) -> tuple[str, dict[str, Any]]:
        """Execute a non-streaming completion across configured keys/providers/fallback models."""
        cfg = get_ai_config()
        timeout_s = int(cfg.get("timeout_seconds") or 18)
        max_retries = max(1, min(3, int(cfg.get("max_outer_retries") or 2)))
        started = time.monotonic()
        last_error: Exception | None = None

        for outer in range(max_retries):
            attempts = self._candidate_attempts()
            if not attempts:
                raise PoolExhausted(last_error)
            for entry, model in attempts:
                try:
                    if entry["provider"] == "gemini":
                        text = self._call_gemini(entry["key"], model, contents, system, timeout_s)
                    else:
                        text = self._call_openrouter(entry["key"], model, contents, system, timeout_s)
                    latency_ms = int((time.monotonic() - started) * 1000)
                    self._record_ok(entry["ref"], latency_ms)
                    trace: dict[str, Any] = {
                        "provider": entry["provider"],
                        "model": model,
                        "latency_ms": latency_ms,
                    }
                    if not public_trace:
                        trace["key_ref"] = entry["ref"]
                    return text, trace
                except Exception as exc:  # noqa: BLE001
                    last_error = exc
                    kind = classify_error(exc)
                    self._record_err(entry["ref"], entry["provider"], model, kind, str(exc), entry["key"])
                    continue
            if outer < max_retries - 1:
                time.sleep(1.5)
        raise PoolExhausted(last_error)

    def stream_call(self, contents: list[Any], system: str | None = None) -> Iterator[tuple[str, str | dict[str, Any]]]:
        """Yield ('delta', text) chunks and finish with ('meta', trace)."""
        cfg = get_ai_config()
        timeout_s = int(cfg.get("timeout_seconds") or 25)
        started = time.monotonic()
        attempts = self._candidate_attempts()
        if not attempts:
            raise PoolExhausted()

        last_error: Exception | None = None
        for entry, model in attempts:
            emitted = False
            try:
                if entry["provider"] == "openrouter" and not any(hasattr(x, "inline_data") for x in contents):
                    for chunk in self._stream_openrouter(entry["key"], model, contents, system, timeout_s):
                        emitted = True
                        yield ("delta", chunk)
                else:
                    # Gemini/Gemma non-blocking fallback streaming: emit real model text cleanly.
                    text = (
                        self._call_gemini(entry["key"], model, contents, system, timeout_s)
                        if entry["provider"] == "gemini"
                        else self._call_openrouter(entry["key"], model, contents, system, timeout_s)
                    )
                    if text:
                        emitted = True
                        yield ("delta", text)
                latency_ms = int((time.monotonic() - started) * 1000)
                self._record_ok(entry["ref"], latency_ms)
                yield ("meta", {"provider": entry["provider"], "model": model, "latency_ms": latency_ms})
                return
            except Exception as exc:  # noqa: BLE001
                last_error = exc
                kind = classify_error(exc)
                self._record_err(entry["ref"], entry["provider"], model, kind, str(exc), entry["key"])
                if emitted:
                    raise
                continue
        raise PoolExhausted(last_error)

    def generate_json(self, contents: list[Any], system: str | None = None, retries: int = 1) -> tuple[dict[str, Any] | None, str, dict[str, Any]]:
        """Call and parse JSON; retries once with a stricter instruction."""
        text, trace = self.call(contents, system=system)
        data = extract_json(text)
        attempts = 1
        while data is None and attempts <= retries:
            retry_contents = list(contents) + [
                "IMPORTANT: Your previous reply was not valid JSON. Reply again with ONLY a "
                "single valid JSON object and no other text, no markdown fences, no reasoning."
            ]
            text, trace2 = self.call(retry_contents, system=system)
            trace2["retried_parse"] = True
            trace = trace2
            data = extract_json(text)
            attempts += 1
        return data, text, trace

    def test_key_live(self, provider: str, key: str, model: str | None = None) -> dict[str, Any]:
        """Run a real minimal ping request against the provider to verify a key works."""
        cfg = get_ai_config()
        target_model = model or (cfg["primary_model"] if provider == "gemini" else cfg["openrouter_model"])
        started = time.monotonic()
        try:
            if provider == "gemini":
                text = self._call_gemini(key, target_model, ["Reply with exactly: pong"], None, 15)
            elif provider == "openrouter":
                text = self._call_openrouter(key, target_model, ["Reply with exactly: pong"], None, 15)
            else:
                return {"ok": False, "provider": provider, "model": target_model, "error": "Unsupported provider."}
            latency_ms = int((time.monotonic() - started) * 1000)
            ok = bool((text or "").strip())
            return {
                "ok": ok,
                "provider": provider,
                "model": target_model,
                "latency_ms": latency_ms,
                "reply_preview": scrub_secret_text((text or "")[:60], known_key=key),
            }
        except Exception as exc:  # noqa: BLE001
            latency_ms = int((time.monotonic() - started) * 1000)
            return {
                "ok": False,
                "provider": provider,
                "model": target_model,
                "latency_ms": latency_ms,
                "kind": classify_error(exc),
                "error": scrub_secret_text(str(exc), known_key=key),
            }

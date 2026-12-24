"""SSRF protection, safe URL validation, website trust classification, and sensitive-field/action guards.

Every outbound URL navigated by Sarthi's integrated browser, proxy, or rendered
as an external link goes through this module. It blocks private/loopback/
link-local/cloud-metadata/reserved IP ranges, embedded credentials, non-HTTP(S)
schemes, obfuscated IP literals, and DNS rebinding to internal addresses.

Sensitive keyword detection uses word boundaries so legitimate Indian form
fields like "PIN Code" (postal code), "Company Name", or "Guide" are NOT
falsely blocked, while passwords, OTPs, MFA codes, CAPTCHAs, payment cards,
CVVs, ATM PINs, and UPI PINs remain strictly hard-blocked.
"""
from __future__ import annotations

import ipaddress
import re
import socket
from urllib.parse import urlparse

BLOCKED_HOSTNAMES = {
    "localhost",
    "localhost.localdomain",
    "ip6-localhost",
    "ip6-loopback",
    "metadata",
    "metadata.google.internal",
    "metadata.goog",
    "metadata.azure.com",
    "169.254.169.254",
    "100.100.100.200",
    "fd00:ec2::254",
}

CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")

# Non-overridable autofill / automation blocklist (even if caller sets user_confirmed=True).
_HARD_BLOCKED_RE = (
    ("password", re.compile(r"\b(?:password|passwd|passcode|pwd|new[\s_-]*password|current[\s_-]*password)\b", re.I)),
    ("otp", re.compile(r"\b(?:otp|one[\s_-]*time[\s_-]*(?:password|passcode|code)|sms[\s_-]*code|mfa[\s_-]*code|2fa[\s_-]*code|totp|auth(?:enticator)?[\s_-]*code)\b", re.I)),
    ("captcha", re.compile(r"\b(?:captcha|recaptcha|hcaptcha|turnstile|security[\s_-]*challenge|verification[\s_-]*image)\b", re.I)),
    ("card", re.compile(r"\b(?:cvv|cvc|csc|credit[\s_-]*card|debit[\s_-]*card|cc[\s_-]*num|card[\s_-]*exp(?:iry)?)\b|(?<!pan[\s_-])(?<!ration[\s_-])(?<!voter[\s_-])(?<!aadhaar[\s_-])(?<!aadhar[\s_-])(?<!id[\s_-])\bcard[\s_-]*(?:no|num|number)\b", re.I)),
    ("payment_pin", re.compile(r"\b(?:atm[\s_-]*pin|upi[\s_-]*pin|mpin|tpin|card[\s_-]*pin|transaction[\s_-]*pin|netbanking[\s_-]*(?:password|pin))\b", re.I)),
    ("signature", re.compile(r"\b(?:e[\s_-]*sign(?:ature)?|digital[\s_-]*signature|dsc[\s_-]*pin)\b", re.I)),
)

# Sensitive personal-data indicators (require explicit user approval & redaction in logs).
_SENSITIVE_FIELD_RE = (
    ("aadhaar", re.compile(r"\b(?:aadhaar|aadhar|uidai|u\.?i\.?d\.?\s*(?:no|number)?)\b", re.I)),
    ("pan", re.compile(r"\b(?:pan[\s_-]*(?:no|num|number|card)?|permanent[\s_-]*account[\s_-]*number)\b", re.I)),
    ("ifsc", re.compile(r"\b(?:ifsc|ifsc[\s_-]*code)\b", re.I)),
    ("account_number", re.compile(r"\b(?:bank[\s_-]*account|account[\s_-]*(?:no|num|number)|a\/c[\s_-]*(?:no|num)?)\b", re.I)),
    ("upi", re.compile(r"\b(?:upi[\s_-]*id|vpa)\b", re.I)),
    ("passport", re.compile(r"\b(?:passport[\s_-]*(?:no|num|number)?)\b", re.I)),
    ("netbanking", re.compile(r"\b(?:netbanking)\b", re.I)),
    ("verification_code", re.compile(r"\b(?:verification[\s_-]*code|security[\s_-]*code)\b", re.I)),
    ("pin", re.compile(r"(?<!\w)(?:pin)(?!\s*(?:code|no|number)\b)(?!code\b)", re.I)),
)

_BLOCKED_AUTOCOMPLETE_RE = re.compile(
    r"(?:current-password|new-password|one-time-code|cc-number|cc-exp|cc-csc|cc-name|cc-type|webauthn)",
    re.I,
)

# Postal PIN code guard — explicit exemption for Indian PIN codes (NOT ATM/UPI PIN).
_POSTAL_PIN_RE = re.compile(r"\b(?:pin\s*code|pincode|postal\s*(?:code|pin)|zip\s*code|zip)\b", re.I)

SENSITIVE_ACTION_KEYWORDS = (
    "final submit",
    "submit application",
    "submit form",
    "confirm and submit",
    "lock application",
    "submit",
    "pay now",
    "make payment",
    "proceed to pay",
    "checkout",
    "authorize payment",
    "e-sign",
    "esign",
    "digital signature",
    "sign document",
    "declare",
    "undertaking",
    "agree to terms",
    "accept terms",
    "send message",
    "change password",
    "update account",
    "delete account",
    "verify otp",
    "send otp",
    "transfer",
    "withdraw",
)

CAPTCHA_MARKERS = (
    "recaptcha",
    "hcaptcha",
    "turnstile",
    "cf-challenge",
    "challenge-platform",
    "g-recaptcha",
    "captcha",
)

PAYMENT_HOST_KEYWORDS = (
    "razorpay",
    "payu",
    "billdesk",
    "ccavenue",
    "sbiepay",
    "paytm",
    "phonepe",
    "stripe.com",
    "bharatpe",
    "paygov",
    "egras",
)

GOV_AFFILIATED_DOMAINS = (
    "aicte-india.org",
    "swayam.gov.in",
    "vidyalakshmi.co.in",
    "nsdl.co.in",
    "utiitsl.com",
    "mygov.in",
    "india.gov.in",
    "cbse.gov.in",
)


class UnsafeURLError(ValueError):
    """Raised when a URL fails scheme, host, port, or SSRF IP validation."""


def extract_origin(url: str) -> str:
    """Return canonical lowercase origin 'scheme://host[:port]' (default ports omitted)."""
    if not url or not isinstance(url, str):
        return ""
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return ""
    scheme = (parsed.scheme or "").lower()
    host = (parsed.hostname or "").lower().rstrip(".")
    if scheme not in ("https", "http") or not host:
        return ""
    port = parsed.port
    fmt_host = f"[{host}]" if ":" in host else host
    if port and not ((scheme == "https" and port == 443) or (scheme == "http" and port == 80)):
        return f"{scheme}://{fmt_host}:{port}"
    return f"{scheme}://{fmt_host}"


def is_safe_display_url(url: str) -> bool:
    """Strict allowlist for URLs rendered in <a href> or returned by AI models."""
    if not url or not isinstance(url, str):
        return False
    cleaned = url.strip()
    if CONTROL_CHAR_RE.search(cleaned):
        return False
    try:
        parsed = urlparse(cleaned)
    except ValueError:
        return False
    if parsed.scheme.lower() not in ("https", "http"):
        return False
    if not parsed.hostname:
        return False
    if parsed.username or parsed.password:
        return False
    return True


def sanitize_display_url(url: str) -> str:
    """Return stripped URL if safe for display/href, else empty string."""
    if not is_safe_display_url(url):
        return ""
    return url.strip()


def _is_forbidden_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    """True if IP is not globally routable unicast (blocks private, loopback, metadata, etc.)."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        return _is_forbidden_ip(ip_obj.ipv4_mapped)
    if isinstance(ip_obj, ipaddress.IPv4Address):
        cgnat = ipaddress.ip_network("100.64.0.0/10")
        benchmark = ipaddress.ip_network("198.18.0.0/15")
        if ip_obj in cgnat or ip_obj in benchmark:
            return True
    if (
        ip_obj.is_private
        or ip_obj.is_loopback
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
        or not ip_obj.is_global
    ):
        return True
    return False


def _parse_ip_literal(host: str) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """Parse standard and obfuscated IPv4/IPv6 literals (decimal, hex, octal, short)."""
    raw = host.strip("[]").rstrip(".")
    try:
        return ipaddress.ip_address(raw)
    except ValueError:
        pass
    try:
        packed = socket.inet_aton(raw)
        return ipaddress.IPv4Address(packed)
    except OSError:
        return None


def _is_loopback_host(host: str) -> bool:
    normalized = host.strip().rstrip(".").lower()
    if normalized in ("localhost", "ip6-localhost", "ip6-loopback"):
        return True
    lit = _parse_ip_literal(normalized)
    return bool(lit is not None and lit.is_loopback)


def resolve_and_validate_host(host: str, port: int, *, allow_loopback: bool = False) -> list[str]:
    """Resolve hostname and ensure ALL resulting IPs are globally routable."""
    normalized = host.strip().rstrip(".").lower()
    if not normalized:
        raise UnsafeURLError("URL must include a hostname.")

    if allow_loopback and _is_loopback_host(normalized):
        lit = _parse_ip_literal(normalized)
        return [str(lit)] if lit is not None else ["127.0.0.1"]

    if (
        normalized in BLOCKED_HOSTNAMES
        or normalized.endswith(".localhost")
        or normalized.endswith(".local")
        or normalized.endswith(".internal")
        or normalized.endswith(".home.arpa")
    ):
        raise UnsafeURLError(f"Access to internal host '{normalized}' is blocked.")

    literal = _parse_ip_literal(normalized)
    if literal is not None:
        if _is_forbidden_ip(literal):
            raise UnsafeURLError("Access to private, loopback, or metadata IP addresses is blocked.")
        return [str(literal)]

    try:
        infos = socket.getaddrinfo(normalized, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise UnsafeURLError(f"Could not resolve host '{normalized}'.") from exc

    ips: list[str] = []
    seen: set[str] = set()
    for info in infos:
        addr = info[4][0]
        if addr in seen:
            continue
        seen.add(addr)
        try:
            ip_obj = ipaddress.ip_address(addr)
        except ValueError as exc:
            raise UnsafeURLError("Host resolved to an invalid IP address.") from exc
        if _is_forbidden_ip(ip_obj):
            raise UnsafeURLError("Host resolves to a blocked private, loopback, or metadata IP address.")
        ips.append(addr)

    if not ips:
        raise UnsafeURLError(f"Host '{normalized}' did not resolve to any public address.")
    return ips


def validate_url(
    url: str,
    *,
    allow_http: bool = False,
    check_dns: bool = True,
    allowed_domains: set[str] | None = None,
    allow_loopback_ports: set[int] | None = None,
) -> tuple[str, list[str]]:
    """Validate URL for safe server-side navigation / fetching.

    Returns (normalized_url, resolved_public_ips). Raises UnsafeURLError on failure.
    `allow_loopback_ports` is strictly for local synthetic E2E tests and NEVER
    exposes private RFC1918 or cloud metadata endpoints.
    """
    if not url or not isinstance(url, str):
        raise UnsafeURLError("Please provide a valid URL.")
    cleaned = url.strip()
    if len(cleaned) > 2048:
        raise UnsafeURLError("URL is too long.")
    if CONTROL_CHAR_RE.search(cleaned):
        raise UnsafeURLError("URL contains disallowed control characters.")

    try:
        parsed = urlparse(cleaned)
    except ValueError as exc:
        raise UnsafeURLError("Malformed URL.") from exc

    scheme = (parsed.scheme or "").lower()
    if not scheme:
        cleaned = "https://" + cleaned
        parsed = urlparse(cleaned)
        scheme = "https"

    if scheme == "http" and not allow_http:
        raise UnsafeURLError("Only HTTPS URLs are allowed for security. Use https:// instead.")
    if scheme not in ("https", "http"):
        raise UnsafeURLError(f"URL scheme '{scheme}' is not allowed.")
    if parsed.username or parsed.password:
        raise UnsafeURLError("URLs with embedded credentials are not allowed.")

    host = parsed.hostname
    if not host:
        raise UnsafeURLError("URL must contain a valid domain name.")

    port = parsed.port or (443 if scheme == "https" else 80)
    is_allowed_test_loopback = bool(
        allow_loopback_ports and port in allow_loopback_ports and _is_loopback_host(host)
    )
    if not is_allowed_test_loopback and port not in (80, 443):
        raise UnsafeURLError(f"Port {port} is blocked for safety.")

    if allowed_domains:
        lower_host = host.lower().rstrip(".")
        if not any(lower_host == d or lower_host.endswith("." + d) for d in allowed_domains):
            raise UnsafeURLError(f"Domain '{lower_host}' is not in the permitted domain list.")

    ips = resolve_and_validate_host(host, port, allow_loopback=is_allowed_test_loopback) if check_dns else []
    return cleaned, ips


def is_gov_domain(url: str) -> bool:
    """True for official Indian government domains (.gov.in / .nic.in)."""
    try:
        host = (urlparse(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return False
    return host.endswith(".gov.in") or host.endswith(".nic.in") or host in ("gov.in", "nic.in")


def classify_website(url: str) -> dict:
    """Classify website origin trust tier honestly."""
    if not url or url == "about:blank":
        return {
            "kind": "blank",
            "label": "Blank tab",
            "origin": "",
            "is_https": False,
            "is_gov_domain": False,
            "trust_note": "No website loaded.",
        }
    origin = extract_origin(url)
    is_https = url.lower().startswith("https://")
    try:
        host = (urlparse(url).hostname or "").lower().rstrip(".")
    except ValueError:
        host = ""

    if is_gov_domain(url) and is_https:
        return {
            "kind": "official_gov",
            "label": "Official .gov.in/.nic.in",
            "origin": origin,
            "is_https": True,
            "is_gov_domain": True,
            "trust_note": "Official Indian government domain over HTTPS. Still verify URL spelling before entering details.",
        }
    if is_https and (
        host.endswith((".ac.in", ".edu.in", ".res.in"))
        or any(host == d or host.endswith("." + d) for d in GOV_AFFILIATED_DOMAINS)
    ):
        return {
            "kind": "gov_affiliated",
            "label": "Government-affiliated / Academic",
            "origin": origin,
            "is_https": True,
            "is_gov_domain": False,
            "trust_note": "Affiliated academic or public-service domain. Confirm authorization on the official portal.",
        }
    if is_https:
        return {
            "kind": "private",
            "label": "Private / External HTTPS",
            "origin": origin,
            "is_https": True,
            "is_gov_domain": False,
            "trust_note": "Not an official .gov.in/.nic.in domain. Do not share sensitive documents unless you trust this origin.",
        }
    return {
        "kind": "unverified",
        "label": "Unverified / Non-HTTPS",
        "origin": origin,
        "is_https": False,
        "is_gov_domain": False,
        "trust_note": "Insecure or unverified origin. Avoid submitting personal information.",
    }


def is_hard_blocked_field(
    label: str,
    input_type: str = "",
    element_name: str = "",
    autocomplete: str = "",
    field_id: str = "",
) -> str | None:
    """Return non-empty reason if field MUST NEVER be autofilled automatically.

    Hard blocks cannot be overridden by user_confirmed=True or AI suggestions.
    Indian postal PIN codes ("PIN Code" / "pincode") are explicitly allowed.
    """
    itype = (input_type or "").lower()
    ac = (autocomplete or "").lower()
    hay = " ".join([label or "", element_name or "", field_id or ""]).strip()

    if itype == "password":
        return "Password fields must always be entered manually by the user."
    if _BLOCKED_AUTOCOMPLETE_RE.search(ac):
        return "Browser security/payment autocomplete field must be entered manually."
    # Check non-PIN hard blocks first.
    for kind, pat in _HARD_BLOCKED_RE:
        if pat.search(hay):
            if kind == "payment_pin":
                return "ATM / UPI / transaction PIN fields are strictly blocked from automation."
            if kind == "otp":
                return "OTP / MFA verification codes must be entered manually and are never stored."
            if kind == "captcha":
                return "CAPTCHA challenges must be completed manually by the user."
            if kind == "card":
                return "Payment card / CVV fields are strictly blocked from automation."
            if kind == "password":
                return "Password fields must always be entered manually by the user."
            if kind == "signature":
                return "Digital signature / e-sign inputs must be handled manually."
    return None


def detect_sensitive_action(label: str, input_type: str = "", element_name: str = "") -> str | None:
    """Return reason string if an element/action requires explicit human approval."""
    hay = " ".join([label or "", element_name or ""]).lower()
    itype = (input_type or "").lower()
    if itype == "password":
        return "Password entry requires manual user input."
    if any(k in hay for k in ("captcha", "recaptcha", "hcaptcha", "turnstile")):
        return "CAPTCHA verification must be completed manually by the user."
    if any(k in hay for k in ("otp", "one-time", "one time password", "verify otp")):
        return "OTP verification requires manual user input."
    for kw in SENSITIVE_ACTION_KEYWORDS:
        if kw in hay:
            return (
                f"Action '{label.strip()[:60]}' appears significant (submission, payment, declaration, "
                "account change, or message) and requires explicit user approval."
            )
    return None


def detect_sensitive_field(
    label: str,
    input_type: str = "",
    element_name: str = "",
    autocomplete: str = "",
    field_id: str = "",
) -> str | None:
    """Return sensitive category name if filling warrants redaction/approval, else None."""
    itype = (input_type or "").lower()
    hay = " ".join([label or "", element_name or "", field_id or ""]).replace("_", " ").replace("-", " ")
    if itype == "password":
        return "password"
    if _BLOCKED_AUTOCOMPLETE_RE.search(autocomplete or ""):
        return "payment_or_auth"
    for kind, pat in _HARD_BLOCKED_RE:
        if pat.search(hay):
            return kind
    # Explicitly do NOT treat Indian postal "PIN code" / "pincode" as a sensitive ATM/UPI PIN.
    is_postal_pin = bool(_POSTAL_PIN_RE.search(hay))
    for kind, pat in _SENSITIVE_FIELD_RE:
        if kind == "pin" and is_postal_pin:
            continue
        if pat.search(hay):
            return kind
    return None


def detect_page_gates(url: str, page_text: str = "", frame_urls: list[str] | None = None) -> list[dict]:
    """Detect CAPTCHA, payment, OTP/login, or legal declaration gates on a page."""
    gates: list[dict] = []
    lower_url = (url or "").lower()
    lower_text = (page_text or "").lower()
    frames = [u.lower() for u in (frame_urls or [])]

    if any(k in lower_url for k in PAYMENT_HOST_KEYWORDS):
        gates.append({"kind": "payment", "message": "Payment gateway detected. Complete payments manually."})
    if any(any(m in f for m in CAPTCHA_MARKERS) for f in frames) or any(
        m in lower_text for m in ("i am not a robot", "enter captcha", "type the characters", "captcha code")
    ):
        gates.append({"kind": "captcha", "message": "CAPTCHA detected. Please take manual control to complete verification."})
    if any(m in lower_text for m in ("enter otp", "one time password", "otp sent to", "verify otp")):
        gates.append({"kind": "otp", "message": "OTP verification detected. Enter the OTP manually — never share OTPs with anyone."})
    if any(m in lower_text for m in ("i hereby declare", "solemnly affirm", "final submission", "under penalty")):
        gates.append({"kind": "declaration", "message": "Legal declaration or final submission detected. Review carefully and confirm manually."})
    return gates

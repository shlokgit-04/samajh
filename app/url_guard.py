"""SSRF protection, safe URL validation, and sensitive-page detection.

Every outbound URL navigated by Sarthi's integrated browser or rendered as an
external link goes through this module. It blocks private/loopback/link-local/
cloud-metadata/reserved IP ranges, embedded credentials, non-HTTP(S) schemes,
and DNS rebinding to internal addresses.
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

SENSITIVE_INPUT_KEYWORDS = (
    "otp",
    "one-time",
    "one time password",
    "passcode",
    "password",
    "passwd",
    "pin",
    "cvv",
    "cvc",
    "card number",
    "cardnumber",
    "aadhaar",
    "aadhar",
    "uid",
    "pan",
    "ifsc",
    "account number",
    "account no",
    "netbanking",
    "upi",
    "captcha",
    "verification code",
    "security code",
)

SENSITIVE_ACTION_KEYWORDS = (
    "final submit",
    "submit application",
    "submit form",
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
    "confirm and submit",
    "lock application",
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


class UnsafeURLError(ValueError):
    """Raised when a URL fails scheme, host, or SSRF IP validation."""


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
    # CGNAT 100.64.0.0/10 is not always marked private in older Python ipaddress tables.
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
    raw = host.strip("[]")
    try:
        return ipaddress.ip_address(raw)
    except ValueError:
        pass
    # Catch integer/octal/hex/short IPv4 encodings like 2130706433, 0x7f000001, 127.1
    try:
        packed = socket.inet_aton(raw)
        return ipaddress.IPv4Address(packed)
    except OSError:
        return None


def resolve_and_validate_host(host: str, port: int) -> list[str]:
    """Resolve hostname and ensure ALL resulting IPs are globally routable."""
    normalized = host.strip().rstrip(".").lower()
    if not normalized:
        raise UnsafeURLError("URL must include a hostname.")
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
) -> tuple[str, list[str]]:
    """Validate URL for safe server-side navigation / fetching.

    Returns (normalized_url, resolved_public_ips). Raises UnsafeURLError on failure.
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
        # Prefer HTTPS when a user types a bare domain like "pmkisan.gov.in".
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
    if port not in (80, 443, 8080, 8443):
        raise UnsafeURLError(f"Port {port} is blocked for safety.")

    if allowed_domains:
        lower_host = host.lower().rstrip(".")
        if not any(lower_host == d or lower_host.endswith("." + d) for d in allowed_domains):
            raise UnsafeURLError(f"Domain '{lower_host}' is not in the permitted domain list.")

    ips = resolve_and_validate_host(host, port) if check_dns else []
    return cleaned, ips


def is_gov_domain(url: str) -> bool:
    """True for official Indian government domains (.gov.in / .nic.in)."""
    try:
        host = (urlparse(url).hostname or "").lower().rstrip(".")
    except ValueError:
        return False
    return host.endswith(".gov.in") or host.endswith(".nic.in") or host in ("gov.in", "nic.in")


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
            return f"Action '{label.strip()[:60]}' appears significant (payment, declaration, or submission) and requires explicit user confirmation."
    return None


def detect_sensitive_field(label: str, input_type: str = "", element_name: str = "") -> str | None:
    """Return reason if filling an input should warn or require user control."""
    itype = (input_type or "").lower()
    hay = " ".join([label or "", element_name or ""]).lower()
    if itype == "password":
        return "password"
    for kw in SENSITIVE_INPUT_KEYWORDS:
        if kw in hay:
            return kw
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

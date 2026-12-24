"""Socket-level SSRF & DNS-rebinding-safe forward proxy for Playwright Chromium.

Why this exists:
Calling `socket.getaddrinfo()` in Python before `route.continue_()` suffers from
a DNS-rebinding TOCTOU gap because Chromium resolves DNS a second time. Running a
tiny loopback HTTP/HTTPS CONNECT proxy that validates host + port + ALL resolved
IPs via `url_guard.validate_url()` and dials the validated IP literal directly
eliminates DNS rebinding for navigations, redirects, subresources, XHR/fetch,
iframes, popups, and WebSockets while preserving native TLS SNI, cookies, and
HTTP/2 behavior.

Zero third-party dependencies (Python stdlib only). Bound strictly to 127.0.0.1.
"""
from __future__ import annotations

import select
import socket
import socketserver
import threading
import time
from typing import Callable
from urllib.parse import urlparse

from . import url_guard

MAX_HEADER_BYTES = 16 * 1024
CONNECT_TIMEOUT_S = 10
RELAY_IDLE_TIMEOUT_S = 45
BLOCK_LOG_CAP = 50


class _ThreadedTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True


def _split_host_port(authority: str, default_port: int) -> tuple[str, int]:
    raw = authority.strip()
    if raw.startswith("["):
        end = raw.find("]")
        if end == -1:
            raise url_guard.UnsafeURLError("Malformed IPv6 authority.")
        host = raw[1:end]
        rest = raw[end + 1 :]
        if rest.startswith(":"):
            return host, int(rest[1:])
        return host, default_port
    if ":" in raw:
        host, port_s = raw.rsplit(":", 1)
        return host, int(port_s)
    return raw, default_port


def _read_http_head(conn: socket.socket) -> tuple[bytes, bytes]:
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = conn.recv(4096)
        if not chunk:
            break
        buf += chunk
        if len(buf) > MAX_HEADER_BYTES:
            raise ValueError("Proxy request header too large.")
    if b"\r\n\r\n" in buf:
        head, tail = buf.split(b"\r\n\r\n", 1)
        return head, tail
    return buf, b""


def _dial_pinned(ips: list[str], port: int) -> socket.socket:
    last_err: OSError | None = None
    for ip in ips:
        try:
            return socket.create_connection((ip, port), timeout=CONNECT_TIMEOUT_S)
        except OSError as exc:
            last_err = exc
    raise last_err or OSError("Could not connect to validated IP.")


def _relay_bidirectional(client_sock: socket.socket, upstream_sock: socket.socket) -> None:
    sockets = [client_sock, upstream_sock]
    last_activity = time.monotonic()
    while True:
        remaining = RELAY_IDLE_TIMEOUT_S - (time.monotonic() - last_activity)
        if remaining <= 0:
            break
        try:
            readable, _, errored = select.select(sockets, [], sockets, min(5.0, remaining))
        except (OSError, ValueError):
            break
        if errored:
            break
        if not readable:
            continue
        for src in readable:
            dst = upstream_sock if src is client_sock else client_sock
            try:
                data = src.recv(16384)
            except OSError:
                return
            if not data:
                return
            try:
                dst.sendall(data)
            except OSError:
                return
            last_activity = time.monotonic()


def _send_proxy_error(conn: socket.socket, status: str, message: str) -> None:
    body = message.encode("utf-8", "replace")
    resp = (
        f"HTTP/1.1 {status}\r\n"
        f"Content-Type: text/plain; charset=utf-8\r\n"
        f"Content-Length: {len(body)}\r\n"
        f"Connection: close\r\n\r\n"
    ).encode("ascii") + body
    try:
        conn.sendall(resp)
    except OSError:
        pass


class SSRFGuardProxy:
    """Loopback validating HTTP/HTTPS CONNECT proxy pinned to resolved safe IPs."""

    def __init__(
        self,
        *,
        allow_http: bool = False,
        allow_loopback_ports: set[int] | None = None,
        on_block: Callable[[str, str], None] | None = None,
    ):
        self.allow_http = bool(allow_http)
        self.allow_loopback_ports = set(allow_loopback_ports or ())
        self._on_block = on_block
        self._lock = threading.Lock()
        self._blocked: list[dict[str, str]] = []
        self._server: _ThreadedTCPServer | None = None
        self._thread: threading.Thread | None = None
        self.port: int = 0

    @property
    def server_url(self) -> str:
        if not self.port:
            raise RuntimeError("SSRFGuardProxy is not started.")
        return f"http://127.0.0.1:{self.port}"

    def blocked_snapshot(self) -> list[dict[str, str]]:
        with self._lock:
            return list(self._blocked[-20:])

    def _record_block(self, host: str, reason: str) -> None:
        safe_host = (host or "unknown")[:120]
        safe_reason = (reason or "blocked")[:160]
        with self._lock:
            self._blocked.append({
                "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "host": safe_host,
                "reason": safe_reason,
            })
            if len(self._blocked) > BLOCK_LOG_CAP:
                self._blocked = self._blocked[-BLOCK_LOG_CAP:]
        if self._on_block is not None:
            try:
                self._on_block(safe_host, safe_reason)
            except Exception:  # noqa: BLE001
                pass

    def start(self) -> str:
        if self._server is not None:
            return self.server_url
        proxy = self

        class Handler(socketserver.BaseRequestHandler):
            def handle(self) -> None:
                # Defense-in-depth: accept loopback clients only.
                peer_ip = self.client_address[0] if self.client_address else ""
                if peer_ip not in ("127.0.0.1", "::1"):
                    return
                conn = self.request
                conn.settimeout(CONNECT_TIMEOUT_S)
                try:
                    head, remainder = _read_http_head(conn)
                except (OSError, ValueError):
                    return
                if not head:
                    return
                lines = head.split(b"\r\n")
                try:
                    req_line = lines[0].decode("latin-1")
                    parts = req_line.split(" ", 2)
                    if len(parts) < 3:
                        _send_proxy_error(conn, "400 Bad Request", "Malformed proxy request.")
                        return
                    method, target, _proto = parts
                except Exception:  # noqa: BLE001
                    _send_proxy_error(conn, "400 Bad Request", "Malformed proxy request.")
                    return

                if method.upper() == "CONNECT":
                    self._handle_connect(conn, target)
                else:
                    self._handle_http(conn, method, target, lines[1:], remainder)

            def _handle_connect(self, conn: socket.socket, target: str) -> None:
                try:
                    host, port = _split_host_port(target, 443)
                except (ValueError, url_guard.UnsafeURLError) as exc:
                    proxy._record_block(target, str(exc))
                    _send_proxy_error(conn, "403 Forbidden", f"Blocked: {exc}")
                    return

                scheme_url = f"https://[{host}]:{port}/" if ":" in host else f"https://{host}:{port}/"
                try:
                    _, ips = url_guard.validate_url(
                        scheme_url,
                        allow_http=proxy.allow_http,
                        check_dns=True,
                        allow_loopback_ports=proxy.allow_loopback_ports,
                    )
                except url_guard.UnsafeURLError as exc:
                    proxy._record_block(host, str(exc))
                    _send_proxy_error(conn, "403 Forbidden", f"Blocked by SSRF guard: {exc}")
                    return

                try:
                    upstream = _dial_pinned(ips, port)
                except OSError:
                    _send_proxy_error(conn, "502 Bad Gateway", "Upstream connection failed.")
                    return
                try:
                    conn.sendall(b"HTTP/1.1 200 Connection Established\r\n\r\n")
                    _relay_bidirectional(conn, upstream)
                finally:
                    try:
                        upstream.close()
                    except OSError:
                        pass

            def _handle_http(
                self,
                conn: socket.socket,
                method: str,
                target: str,
                raw_headers: list[bytes],
                remainder: bytes,
            ) -> None:
                parsed = urlparse(target)
                host = parsed.hostname or ""
                if not host:
                    _send_proxy_error(conn, "400 Bad Request", "Missing target host.")
                    return
                try:
                    _, ips = url_guard.validate_url(
                        target,
                        allow_http=proxy.allow_http,
                        check_dns=True,
                        allow_loopback_ports=proxy.allow_loopback_ports,
                    )
                except url_guard.UnsafeURLError as exc:
                    proxy._record_block(host, str(exc))
                    _send_proxy_error(conn, "403 Forbidden", f"Blocked by SSRF guard: {exc}")
                    return

                port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
                try:
                    upstream = _dial_pinned(ips, port)
                except OSError:
                    _send_proxy_error(conn, "502 Bad Gateway", "Upstream connection failed.")
                    return

                try:
                    path = parsed.path or "/"
                    if parsed.query:
                        path = f"{path}?{parsed.query}"
                    out_lines = [f"{method} {path} HTTP/1.1".encode("latin-1")]
                    for h in raw_headers:
                        low = h.lower()
                        if low.startswith((b"proxy-connection:", b"proxy-authorization:", b"connection:")):
                            continue
                        out_lines.append(h)
                    out_lines.append(b"Connection: close")
                    packet = b"\r\n".join(out_lines) + b"\r\n\r\n" + remainder
                    upstream.sendall(packet)
                    _relay_bidirectional(conn, upstream)
                except OSError:
                    pass
                finally:
                    try:
                        upstream.close()
                    except OSError:
                        pass

        self._server = _ThreadedTCPServer(("127.0.0.1", 0), Handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name="samajh-ssrf-proxy",
            daemon=True,
        )
        self._thread.start()
        return self.server_url

    def stop(self) -> None:
        srv = self._server
        self._server = None
        self.port = 0
        if srv is not None:
            try:
                srv.shutdown()
                srv.server_close()
            except Exception:  # noqa: BLE001
                pass
        if self._thread is not None:
            self._thread.join(timeout=2)
            self._thread = None

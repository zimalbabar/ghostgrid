import http.client
import ipaddress
import socket
import ssl
import time
from urllib.parse import urlsplit, urlunsplit


def monitor_url(value: str) -> str:
    if len(value) > 1024 or any(ord(char) <= 32 or ord(char) == 127 for char in value):
        raise ValueError("Enter a valid HTTPS endpoint.")
    url = urlsplit(value)
    host = (url.hostname or "").rstrip(".").encode("idna").decode("ascii")
    if (
        url.scheme != "https" or url.port not in (None, 443) or url.username is not None
        or url.fragment or "." not in host
        or any(not label or not label[0].isalnum() or not label[-1].isalnum()
               or any(not (char.isalnum() or char == "-") for char in label)
               for label in host.split("."))
        or host.endswith((".localhost", ".local", ".internal", ".test", ".invalid", ".example"))
    ):
        raise ValueError("Use a public HTTPS hostname on port 443.")
    try:
        ipaddress.ip_address(host)
    except ValueError:
        return urlunsplit(("https", host, url.path or "/", url.query, ""))
    raise ValueError("Use a public DNS hostname.")


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host: str, address: str):
        super().__init__(host, timeout=5, context=ssl.create_default_context())
        self.address = address

    def connect(self):
        sock = socket.create_connection((self.address, 443), self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except BaseException:
            sock.close()
            raise


def probe(url: str) -> dict:
    started = time.monotonic()
    code = None
    error = None
    try:
        target = urlsplit(monitor_url(url))
        addresses = {
            entry[4][0]
            for entry in socket.getaddrinfo(target.hostname, 443, socket.AF_INET, socket.SOCK_STREAM)
        }
        if not addresses or any(
            not ipaddress.ip_address(address).is_global or ipaddress.ip_address(address).is_multicast
            for address in addresses
        ):
            raise ValueError("Public IPv4 address required.")
        connection = PinnedHTTPSConnection(target.hostname, sorted(addresses)[0])
        try:
            path = urlunsplit(("", "", target.path, target.query, ""))
            connection.request("GET", path, headers={"User-Agent": "GhostGrid-Monitor/1.0"})
            code = connection.getresponse().status
        finally:
            connection.close()
    except (OSError, ValueError, http.client.HTTPException):
        error = "DNS, connection, or TLS check failed"
    return {
        "ok": code is not None and 200 <= code < 300,
        "code": code,
        "error": error,
        "latency": round((time.monotonic() - started) * 1000),
    }

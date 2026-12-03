from starlette.requests import Request

from services.request_context import resolve_client_ip


def _request(peer: str, headers: dict[str, str] | None = None) -> Request:
    raw_headers = [(key.lower().encode(), value.encode()) for key, value in (headers or {}).items()]
    return Request({"type": "http", "method": "POST", "path": "/v1/chat/completions", "headers": raw_headers, "client": (peer, 1234)})


def test_prefers_cloudflare_ip_from_local_proxy():
    request = _request("127.0.0.1", {"cf-connecting-ip": "203.0.113.9", "x-real-ip": "198.51.100.4"})
    assert resolve_client_ip(request) == "203.0.113.9"


def test_uses_first_forwarded_ip_from_local_proxy():
    request = _request("127.0.0.1", {"x-forwarded-for": "198.51.100.8, 172.68.1.2"})
    assert resolve_client_ip(request) == "198.51.100.8"


def test_does_not_trust_forwarded_header_from_direct_client():
    request = _request("192.0.2.25", {"cf-connecting-ip": "203.0.113.44"})
    assert resolve_client_ip(request) == "192.0.2.25"


def test_ignores_invalid_forwarded_values():
    request = _request("127.0.0.1", {"cf-connecting-ip": "not-an-ip", "x-real-ip": "198.51.100.7"})
    assert resolve_client_ip(request) == "198.51.100.7"

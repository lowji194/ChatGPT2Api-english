from __future__ import annotations

import ipaddress
from contextvars import ContextVar, Token

from fastapi import Request


_client_ip: ContextVar[str] = ContextVar("client_ip", default="")
_request_path: ContextVar[str] = ContextVar("request_path", default="")


def _valid_ip(value: object) -> str:
    candidate = str(value or "").strip()
    if not candidate:
        return ""
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return ""


def resolve_client_ip(request: Request) -> str:
    """Resolve the caller IP without trusting forwarded headers from direct clients."""
    peer_ip = _valid_ip(request.client.host if request.client else "")
    if peer_ip not in {"127.0.0.1", "::1"}:
        return peer_ip

    candidates = [
        request.headers.get("cf-connecting-ip"),
        request.headers.get("x-real-ip"),
    ]
    forwarded_for = str(request.headers.get("x-forwarded-for") or "")
    if forwarded_for:
        candidates.extend(part.strip() for part in forwarded_for.split(","))
    for candidate in candidates:
        if resolved := _valid_ip(candidate):
            return resolved
    return peer_ip


def bind_client_ip(value: str) -> Token[str]:
    return _client_ip.set(value)


def reset_client_ip(token: Token[str]) -> None:
    _client_ip.reset(token)


def get_client_ip() -> str:
    return _client_ip.get()


def bind_request_path(value: str) -> Token[str]:
    return _request_path.set(value)


def reset_request_path(token: Token[str]) -> None:
    _request_path.reset(token)


def get_request_path() -> str:
    return _request_path.get()

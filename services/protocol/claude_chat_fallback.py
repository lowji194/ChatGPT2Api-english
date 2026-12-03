from __future__ import annotations

import os
import json
from typing import Any

from curl_cffi import requests

from utils.helper import UpstreamHTTPError


def is_legacy_conversation_404(exc: Exception) -> bool:
    return (
        isinstance(exc, UpstreamHTTPError)
        and exc.status_code == 404
        and exc.context == "/backend-api/conversation"
    )


def _enabled() -> bool:
    return os.getenv("CHATGPT2API_CLAUDE_FALLBACK_ENABLED", "").strip().lower() in {
        "1", "true", "yes", "on",
    }


def request_chat_completion(body: dict[str, Any]) -> dict[str, Any]:
    if not _enabled():
        raise RuntimeError("Claude fallback is disabled")
    url = os.getenv("CHATGPT2API_CLAUDE_FALLBACK_URL", "").strip()
    api_key = os.getenv("CHATGPT2API_CLAUDE_FALLBACK_API_KEY", "").strip()
    model = os.getenv(
        "CHATGPT2API_CLAUDE_FALLBACK_MODEL",
        "claude-sonnet-4-6",
    ).strip()
    timeout = float(os.getenv("CHATGPT2API_CLAUDE_FALLBACK_TIMEOUT", "120"))
    if not url or not api_key:
        raise RuntimeError("Claude fallback URL or API key is missing")

    payload = dict(body)
    payload["model"] = model
    payload["stream"] = False
    response = requests.post(
        url,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        json=payload,
        timeout=timeout,
    )
    if not 200 <= response.status_code < 300:
        raise UpstreamHTTPError("claude_fallback", response.status_code, response.text)
    result = response.json()
    if not isinstance(result, dict) or not isinstance(result.get("choices"), list):
        raise RuntimeError("Claude fallback returned an invalid chat completion")
    result["fallback"] = {
        "provider": "claude2api",
        "reason": "legacy_conversation_404",
    }
    return result


def stream_chat_completion(body: dict[str, Any]):
    if not _enabled():
        raise RuntimeError("Claude fallback is disabled")
    url = os.getenv("CHATGPT2API_CLAUDE_FALLBACK_URL", "").strip()
    api_key = os.getenv("CHATGPT2API_CLAUDE_FALLBACK_API_KEY", "").strip()
    model = os.getenv("CHATGPT2API_CLAUDE_FALLBACK_MODEL", "claude-sonnet-4-6").strip()
    timeout = float(os.getenv("CHATGPT2API_CLAUDE_FALLBACK_TIMEOUT", "120"))
    if not url or not api_key:
        raise RuntimeError("Claude fallback URL or API key is missing")
    response = requests.post(
        url,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {api_key}"},
        json={**body, "model": model, "stream": True, "stream_options": {"include_usage": True}},
        timeout=timeout,
        stream=True,
    )
    try:
        if not 200 <= response.status_code < 300:
            raise UpstreamHTTPError("claude_fallback", response.status_code, response.text)
        for raw in response.iter_lines():
            line = raw.decode("utf-8") if isinstance(raw, bytes) else str(raw)
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                return
            if data:
                yield json.loads(data)
    finally:
        response.close()

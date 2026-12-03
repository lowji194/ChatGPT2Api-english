from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Field

from api.image_inputs import parse_image_edit_request, read_image_sources
from api.support import require_api_identity, require_identity, resolve_image_base_url
from services.content_filter import check_request, request_role_text, request_shape, request_text
from services.account_service import account_service
from services.rental_service import rental_service
from services.log_service import LoggedCall
from services.protocol import (
    anthropic_v1_messages,
    openai_v1_chat_complete,
    openai_v1_image_edit,
    openai_v1_image_generations,
    openai_v1_models,
    openai_v1_response,
    openai_search,
)


class ImageGenerationRequest(BaseModel):
    prompt: str = Field(..., min_length=1)
    model: str = "gpt-image-2"
    n: int = Field(default=1, ge=1, le=4)
    size: str | None = None
    quality: str = "auto"
    response_format: str = "b64_json"
    history_disabled: bool = True
    stream: bool | None = None


class ChatCompletionRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    model: str | None = None
    prompt: str | None = None
    n: int | None = None
    stream: bool | None = None
    modalities: list[str] | None = None
    messages: list[dict[str, object]] | None = None


class ResponseCreateRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    model: str | None = None
    input: object | None = None
    tools: list[dict[str, object]] | None = None
    tool_choice: object | None = None
    stream: bool | None = None


class AnthropicMessageRequest(BaseModel):
    model_config = ConfigDict(extra="allow")
    model: str | None = None
    messages: list[dict[str, object]] | None = None
    system: object | None = None
    stream: bool | None = None


class SearchRequest(BaseModel):
    prompt: str = Field(..., min_length=1)


async def filter_or_log(call: LoggedCall, text: str) -> None:
    try:
        await run_in_threadpool(check_request, text)
    except HTTPException as exc:
        call.log("Generation failed", status="failed", error=str(exc.detail))
        raise


def create_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/models")
    async def list_models_for_web(authorization: str | None = Header(default=None)):
        require_identity(authorization)
        try:
            return await run_in_threadpool(openai_v1_models.list_models)
        except Exception as exc:
            raise HTTPException(status_code=502, detail={"error": str(exc)}) from exc

    @router.get("/v1/models")
    async def list_models(authorization: str | None = Header(default=None)):
        identity = require_api_identity(authorization, endpoint="/v1/models", model="-", summary="Model list")
        try:
            result = await run_in_threadpool(openai_v1_models.list_models)
            if identity.get("role") == "rental" and isinstance(result, dict):
                key = rental_service.get(str(identity["id"]))
                if key is None:
                    raise HTTPException(status_code=401, detail={"error": "Invalid rental key"})
                allowed = set(key["allowed_models"])
                if allowed:
                    result = {**result, "data": [entry for entry in result.get("data", [])
                                                  if isinstance(entry, dict) and entry.get("id") in allowed]}
            return result
        except HTTPException:
            raise
        except Exception as exc:
            raise HTTPException(status_code=502, detail={"error": str(exc)}) from exc

    @router.get("/v1/image-quota")
    async def get_image_quota(authorization: str | None = Header(default=None)):
        identity = require_api_identity(authorization, endpoint="/v1/image-quota", model="-", summary="Image quota")
        if identity.get("role") == "rental":
            key = rental_service.get(str(identity["id"]))
            if key is None:
                raise HTTPException(status_code=401, detail={"error": "Invalid rental key"})
            return {
                "object": "image_quota",
                "unit": "requests",
                "unlimited": True,
                "total_remaining": key["quota_remaining"],
                "quota_limit": key["quota_limit"],
                "used_total": key["used_total"],
                "expires_at": key["expires_at"],
            }
        stats = await run_in_threadpool(account_service.get_stats)
        return {
            "object": "image_quota",
            "total_remaining": int(stats.get("total_quota") or 0),
            "active_accounts": int(stats.get("active") or 0),
            "limited_accounts": int(stats.get("limited") or 0),
            "unit": "images",
        }

    @router.post("/v1/images/generations")
    async def generate_images(
            body: ImageGenerationRequest,
            request: Request,
            authorization: str | None = Header(default=None),
    ):
        payload = body.model_dump(mode="python")
        identity = require_api_identity(
            authorization, endpoint="/v1/images/generations", model=body.model,
            summary="Text-to-image", request_text=body.prompt, user_message=body.prompt,
        )
        payload["base_url"] = resolve_image_base_url(request)
        call = LoggedCall(identity, "/v1/images/generations", body.model, "Text-to-image", request_text=body.prompt)
        await filter_or_log(call, body.prompt)
        return await call.run(openai_v1_image_generations.handle, payload)

    @router.post("/v1/images/edits")
    async def edit_images(
            request: Request,
            authorization: str | None = Header(default=None),
    ):
        authenticated = require_identity(authorization)
        payload, image_sources, mask_sources = await parse_image_edit_request(request)
        prompt = str(payload["prompt"])
        model = str(payload["model"])
        identity = require_api_identity(
            authorization, identity=authenticated, endpoint="/v1/images/edits", model=model,
            summary="Image editing", request_text=prompt, user_message=prompt,
        )
        call = LoggedCall(identity, "/v1/images/edits", model, "Image editing", request_text=prompt)
        await filter_or_log(call, prompt)
        payload["images"] = await read_image_sources(image_sources)
        if mask_sources:
            payload["mask"] = await read_image_sources(mask_sources)
        payload["base_url"] = resolve_image_base_url(request)
        return await call.run(openai_v1_image_edit.handle, payload)

    @router.post("/v1/chat/completions")
    async def create_chat_completion(body: ChatCompletionRequest, authorization: str | None = Header(default=None)):
        payload = body.model_dump(mode="python")
        model = str(payload.get("model") or "auto")
        request_preview = request_text(payload.get("prompt"), payload.get("messages"))
        system_prompt = request_role_text(payload.get("messages"), "system", "developer")
        user_message = request_text(payload.get("prompt"), request_role_text(payload.get("messages"), "user"))
        identity = require_api_identity(
            authorization, endpoint="/v1/chat/completions", model=model, summary="Text generation",
            request_text=request_preview, system_prompt=system_prompt, user_message=user_message,
            request_shape=request_shape(payload.get("messages")),
        )
        call = LoggedCall(
            identity,
            "/v1/chat/completions",
            model,
            "Text generation",
            request_text=request_preview,
            system_prompt=system_prompt,
            user_message=user_message,
            request_shape=request_shape(payload.get("messages")),
        )
        await filter_or_log(call, request_preview)
        return await call.run(openai_v1_chat_complete.handle, payload)

    @router.post("/v1/responses")
    async def create_response(body: ResponseCreateRequest, authorization: str | None = Header(default=None)):
        payload = body.model_dump(mode="python")
        model = str(payload.get("model") or "auto")
        request_preview = request_text(payload.get("input"), payload.get("instructions"))
        system_prompt = request_text(payload.get("instructions"), request_role_text(payload.get("input"), "system", "developer"))
        user_message = request_role_text(payload.get("input"), "user") or (request_text(payload.get("input")) if isinstance(payload.get("input"), str) else "")
        identity = require_api_identity(
            authorization, endpoint="/v1/responses", model=model, summary="Responses",
            request_text=request_preview, system_prompt=system_prompt, user_message=user_message,
            request_shape=request_shape(payload.get("input")),
        )
        call = LoggedCall(
            identity,
            "/v1/responses",
            model,
            "Responses",
            request_text=request_preview,
            system_prompt=system_prompt,
            user_message=user_message,
            request_shape=request_shape(payload.get("input")),
        )
        await filter_or_log(call, request_preview)
        return await call.run(openai_v1_response.handle, payload)

    @router.post("/v1/messages")
    async def create_message(
            body: AnthropicMessageRequest,
            authorization: str | None = Header(default=None),
            x_api_key: str | None = Header(default=None, alias="x-api-key"),
            anthropic_version: str | None = Header(default=None, alias="anthropic-version"),
    ):
        payload = body.model_dump(mode="python")
        model = str(payload.get("model") or "auto")
        request_preview = request_text(payload.get("system"), payload.get("messages"), payload.get("tools"))
        resolved_auth = authorization or (f"Bearer {x_api_key}" if x_api_key else None)
        identity = require_api_identity(
            resolved_auth, endpoint="/v1/messages", model=model, summary="Messages",
            request_text=request_preview, system_prompt=request_text(payload.get("system")),
            user_message=request_role_text(payload.get("messages"), "user"),
            request_shape=request_shape(payload.get("messages")),
        )
        call = LoggedCall(
            identity, "/v1/messages", model, "Messages",
            request_text=request_preview,
            system_prompt=request_text(payload.get("system")),
            user_message=request_role_text(payload.get("messages"), "user"),
        )
        await filter_or_log(call, request_preview)
        return await call.run(anthropic_v1_messages.handle, payload, sse="anthropic")

    @router.post("/v1/search")
    async def search(body: SearchRequest, authorization: str | None = Header(default=None)):
        identity = require_api_identity(
            authorization, endpoint="/v1/search", model=openai_search.MODEL,
            summary="Search", request_text=body.prompt, user_message=body.prompt,
        )
        call = LoggedCall(identity, "/v1/search", openai_search.MODEL, "Search", request_text=body.prompt)
        await filter_or_log(call, body.prompt)
        return await call.run(openai_search.handle, body.model_dump(mode="python"))

    return router

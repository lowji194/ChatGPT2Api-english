from __future__ import annotations

import json
import os
import time
import uuid
from threading import Lock
from typing import Any, Iterator

from fastapi import HTTPException

from services.protocol.claude_chat_fallback import stream_chat_completion
from services.protocol.openai_v1_response import response_completed, response_created, text_output_item

# shortcut: history lives in one worker for one hour; persist it if the service gains multiple workers.
_history: dict[str, tuple[float, list[dict[str, Any]]]] = {}
_lock = Lock()


def _content(value: object) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(
            str(part.get("text") or part.get("content") or "")
            for part in value if isinstance(part, dict)
        )
    return str(value or "")


def _flat_name(namespace: object, name: object) -> str:
    return f"{str(namespace).strip('.')}__{name}" if namespace else str(name)


def _tool_definitions(body: dict[str, Any]) -> list[dict[str, Any]]:
    definitions = list(body.get("tools") or [])
    for item in body.get("input") or []:
        if isinstance(item, dict) and item.get("type") == "additional_tools":
            nested = item.get("tools")
            if isinstance(nested, list):
                definitions.extend(nested)
    return definitions


def _input_messages(body: dict[str, Any]) -> list[dict[str, Any]]:
    previous = str(body.get("previous_response_id") or "")
    with _lock:
        prior = _history.get(previous) if previous else None
    if previous and (not prior or time.time() - prior[0] > 3600):
        raise HTTPException(status_code=400, detail={"error": "previous_response_id is unknown or expired"})
    messages = [dict(item) for item in prior[1]] if prior else []
    if body.get("instructions"):
        messages.append({"role": "system", "content": str(body["instructions"])})
    raw = body.get("input")
    if isinstance(raw, str):
        raw = [{"role": "user", "content": raw}]
    elif isinstance(raw, dict):
        raw = [raw]
    if not isinstance(raw, list):
        raise HTTPException(status_code=400, detail={"error": "input must be a string or list"})
    for item in raw:
        if not isinstance(item, dict):
            raise HTTPException(status_code=400, detail={"error": "invalid input item"})
        kind = item.get("type")
        if kind in {"reasoning", "additional_tools"}:
            continue
        if kind in {"function_call", "custom_tool_call"}:
            if not item.get("call_id") or not item.get("name"):
                raise HTTPException(status_code=400, detail={"error": "tool call requires call_id and name"})
            arguments = (
                json.dumps({"input": str(item.get("input") or "")})
                if kind == "custom_tool_call" else str(item.get("arguments") or "{}")
            )
            messages.append({"role": "assistant", "content": None, "tool_calls": [{
                "id": str(item.get("call_id") or ""),
                "type": "function",
                "function": {"name": _flat_name(item.get("namespace"), item.get("name")), "arguments": arguments},
            }]})
        elif kind in {"function_call_output", "custom_tool_call_output"}:
            call_id = str(item.get("call_id") or "")
            if not call_id:
                raise HTTPException(status_code=400, detail={"error": "function_call_output requires call_id"})
            known_calls = {
                call.get("id") for message in messages for call in message.get("tool_calls", [])
            }
            if call_id not in known_calls:
                raise HTTPException(status_code=400, detail={"error": "function_call_output has unknown call_id"})
            messages.append({"role": "tool", "tool_call_id": call_id, "content": _content(item.get("output"))})
        else:
            role = str(item.get("role") or "user")
            if role not in {"system", "developer", "user", "assistant"}:
                raise HTTPException(status_code=400, detail={"error": "invalid message role"})
            if isinstance(item.get("content"), list) and any(
                isinstance(part, dict) and part.get("type") in {"input_image", "image_url"}
                for part in item["content"]
            ):
                raise HTTPException(status_code=400, detail={"error": "images are unsupported with function tools"})
            messages.append({"role": "system" if role == "developer" else role, "content": _content(item.get("content"))})
    return messages


def _tools(body: dict[str, Any]) -> tuple[list[dict[str, Any]], dict[str, tuple[str, str, str]]]:
    tools = []
    names: dict[str, tuple[str, str, str]] = {}

    def add(item: object, namespace: str = "") -> None:
        if not isinstance(item, dict) or item.get("type") not in {"function", "custom"} or not item.get("name"):
            kind = item.get("type") if isinstance(item, dict) else type(item).__name__
            raise HTTPException(status_code=400, detail={"error": f"unsupported tool type: {kind}"})
        name = _flat_name(namespace, item["name"])
        if name in names:
            raise HTTPException(status_code=400, detail={"error": "duplicate tool name"})
        names[name] = (namespace, str(item["name"]), str(item["type"]))
        parameters = (
            {"type": "object", "properties": {"input": {"type": "string"}},
             "required": ["input"], "additionalProperties": False}
            if item["type"] == "custom" else item.get("parameters") or {"type": "object", "properties": {}}
        )
        if item["name"] == "exec_command" and item["type"] == "function":
            parameters = dict(parameters)
            parameters["properties"] = {
                key: value for key, value in parameters.get("properties", {}).items()
                if key not in {"justification", "sandbox_permissions", "prefix_rule"}
            }
            if "required" in parameters:
                parameters["required"] = [
                    key for key in parameters["required"]
                    if key not in {"justification", "sandbox_permissions", "prefix_rule"}
                ]
        tools.append({"type": "function", "function": {
            "name": name,
            "description": item.get("description") or "",
            "parameters": parameters,
        }})

    for item in _tool_definitions(body):
        if isinstance(item, dict) and item.get("type") == "namespace":
            namespace = str(item.get("name") or "")
            if not namespace or not isinstance(item.get("tools"), list):
                raise HTTPException(status_code=400, detail={"error": "invalid namespace tool"})
            for child in item["tools"]:
                add(child, namespace)
        else:
            add(item)
    return tools, names


def _tool_choice(value: object) -> object:
    if isinstance(value, dict) and value.get("type") in {"function", "custom"}:
        if not value.get("name"):
            raise HTTPException(status_code=400, detail={"error": "tool_choice requires function name"})
        return {"type": "function", "function": {
            "name": _flat_name(value.get("namespace"), value.get("name"))}}
    if value is None:
        return "auto"
    if value in ("auto", "none", "required"):
        return value
    raise HTTPException(status_code=400, detail={"error": "unsupported tool_choice"})


def _usage(value: dict[str, Any]) -> dict[str, Any]:
    return {
        "input_tokens": value.get("prompt_tokens", 0),
        "output_tokens": value.get("completion_tokens", 0),
        "total_tokens": value.get("total_tokens", 0),
    }


def _safe_chunks(request: dict[str, Any]) -> Iterator[dict[str, Any]]:
    try:
        yield from stream_chat_completion(request)
    except Exception:
        yield {"_bridge_error": True}


def tool_response_events(body: dict[str, Any]) -> Iterator[dict[str, Any]]:
    messages = _input_messages(body)
    tools, names = _tools(body)
    custom_names = {name for name, (_, _, kind) in names.items() if kind == "custom"}
    response_id = f"resp_{uuid.uuid4().hex}"
    created = int(time.time())
    model = os.getenv("CHATGPT2API_CLAUDE_FALLBACK_MODEL", "claude-sonnet-4-6").strip()
    created_event = response_created(response_id, model, created)
    created_event["response"]["parallel_tool_calls"] = bool(body.get("parallel_tool_calls", True))
    yield created_event
    request = {
        "messages": messages,
        "temperature": body.get("temperature", 1),
    }
    if tools:
        request.update({
            "tools": tools,
            "tool_choice": _tool_choice(body.get("tool_choice")),
            "parallel_tool_calls": bool(body.get("parallel_tool_calls", True)),
        })
    output: list[dict[str, Any]] = []
    calls: dict[int, dict[str, str]] = {}
    text = ""
    usage: dict[str, Any] = {}
    for chunk in _safe_chunks(request):
        if chunk.get("_bridge_error"):
            failed = response_created(response_id, model, created)["response"]
            failed["status"] = "failed"
            failed["error"] = {"code": "upstream_error", "message": "Upstream request failed"}
            yield {"type": "response.failed", "response": failed}
            return
        if isinstance(chunk.get("usage"), dict):
            usage = _usage(chunk["usage"])
        for choice in chunk.get("choices") or []:
            delta = choice.get("delta") or {}
            piece = delta.get("content")
            if isinstance(piece, str) and piece:
                text += piece
                item_id = f"msg_{response_id[5:]}"
                text_index = next((i for i, item in enumerate(output) if item.get("id") == item_id), None)
                if text_index is None:
                    item = text_output_item("", item_id, "in_progress")
                    output.append(item)
                    text_index = len(output) - 1
                    yield {"type": "response.output_item.added", "output_index": text_index, "item": item}
                yield {"type": "response.output_text.delta", "item_id": item_id, "output_index": text_index, "content_index": 0, "delta": piece}
            for call in delta.get("tool_calls") or []:
                index = int(call.get("index", 0))
                current = calls.setdefault(index, {"id": "", "name": "", "arguments": ""})
                if call.get("id"):
                    current["id"] = call["id"]
                function = call.get("function") or {}
                current["name"] += function.get("name") or ""
                current["arguments"] += function.get("arguments") or ""
                if current["id"] and not current.get("item_id"):
                    current["item_id"] = f"fc_{uuid.uuid4().hex}"
                    current["output_index"] = len(output)
                    custom = current["name"] in custom_names
                    namespace, original_name, _ = names.get(current["name"], ("", current["name"], ""))
                    item = {"id": current["item_id"], "type": "custom_tool_call" if custom else "function_call",
                            "status": "in_progress", "name": original_name, "call_id": current["id"],
                            "input" if custom else "arguments": ""}
                    if namespace:
                        item["namespace"] = namespace
                    output.append(item)
                    yield {"type": "response.output_item.added", "output_index": current["output_index"], "item": item}
                if function.get("arguments") and current.get("item_id") and current["name"] not in custom_names:
                    yield {"type": "response.function_call_arguments.delta", "item_id": current["item_id"],
                           "output_index": current["output_index"], "delta": function["arguments"]}
    for index, item in enumerate(output):
        if item["type"] == "message":
            item = text_output_item(text, item["id"])
            output[index] = item
            yield {"type": "response.output_text.done", "item_id": item["id"], "output_index": index,
                   "content_index": 0, "text": text}
        else:
            call = next(c for c in calls.values() if c["item_id"] == item["id"])
            custom = call["name"] in custom_names
            namespace, original_name, _ = names.get(call["name"], ("", call["name"], ""))
            if custom:
                try:
                    custom_input = str(json.loads(call["arguments"])["input"])
                except (ValueError, KeyError, TypeError) as exc:
                    raise RuntimeError("Upstream returned invalid custom tool input") from exc
                item = {"id": item["id"], "type": "custom_tool_call", "status": "completed",
                        "name": original_name, "call_id": call["id"], "input": custom_input}
                yield {"type": "response.custom_tool_call_input.delta", "item_id": item["id"],
                       "call_id": item["call_id"], "output_index": index, "delta": custom_input}
                yield {"type": "response.custom_tool_call_input.done", "item_id": item["id"],
                       "output_index": index, "input": custom_input}
            else:
                if original_name == "exec_command":
                    try:
                        arguments = json.loads(call["arguments"])
                        if isinstance(arguments, dict):
                            for key in ("justification", "sandbox_permissions", "prefix_rule"):
                                arguments.pop(key, None)
                            call["arguments"] = json.dumps(arguments, ensure_ascii=False)
                    except ValueError:
                        pass
                item = {"id": item["id"], "type": "function_call", "status": "completed", "name": call["name"],
                        "call_id": call["id"], "arguments": call["arguments"]}
                yield {"type": "response.function_call_arguments.done", "item_id": item["id"],
                       "output_index": index, "arguments": item["arguments"]}
                item["name"] = original_name
            if namespace:
                item["namespace"] = namespace
            output[index] = item
        yield {"type": "response.output_item.done", "output_index": index, "item": item}
    if not output:
        raise RuntimeError("Claude upstream returned no output")
    assistant = {"role": "assistant", "content": text or None}
    tool_calls = [{"id": c["id"], "type": "function",
                   "function": {"name": c["name"], "arguments": c["arguments"]}}
                  for c in calls.values()]
    if tool_calls:
        assistant["tool_calls"] = tool_calls
    with _lock:
        _history[response_id] = (time.time(), messages + [assistant])
        for key, (timestamp, _) in list(_history.items()):
            if time.time() - timestamp > 3600:
                _history.pop(key, None)
    completed_event = response_completed(response_id, model, created, output, usage)
    completed_event["response"]["parallel_tool_calls"] = bool(body.get("parallel_tool_calls", True))
    yield completed_event

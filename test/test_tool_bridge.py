import json
import os
import unittest
from unittest.mock import patch
from fastapi import HTTPException

from services.protocol.responses_tool_bridge import tool_response_events, _history


class ToolBridgeTests(unittest.TestCase):
    def setUp(self):
        _history.clear()

    def test_tool_roundtrip_and_stream_events(self):
        calls = []

        def stream(request):
            calls.append(request)
            if len(calls) == 1:
                yield {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_abc",
                    "function": {"name": "add", "arguments": "{\"a\": 1,\"b\": 2}"}}]}}]}
                yield {"usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}
            else:
                yield {"choices": [{"delta": {"content": "3"}}]}

        first = {"model": "claude-sonnet-4-6", "instructions": "Use the tool", "input": "Add",
                 "tools": [{"type": "function", "name": "add",
                            "parameters": {"type": "object", "properties": {"a": {"type": "integer"}}}}],
                 "parallel_tool_calls": False}
        with patch("services.protocol.responses_tool_bridge.stream_chat_completion", stream):
            events = list(tool_response_events(first))
            response = events[-1]["response"]
            self.assertEqual(response["output"][0]["type"], "function_call")
            self.assertEqual(response["output"][0]["call_id"], "call_abc")
            self.assertEqual(response["usage"]["total_tokens"], 15)
            self.assertIn("response.function_call_arguments.delta", [e["type"] for e in events])
            second = {"model": "claude-sonnet-4-6", "previous_response_id": response["id"],
                      "input": [{"type": "function_call_output", "call_id": "call_abc", "output": "3"}]}
            answer = list(tool_response_events(second))[-1]["response"]
        self.assertEqual(answer["output"][0]["content"][0]["text"], "3")
        self.assertEqual(calls[1]["messages"][-2]["tool_calls"][0]["id"], "call_abc")
        self.assertEqual(calls[1]["messages"][-1]["tool_call_id"], "call_abc")

    def test_invalid_tool_choice_and_call_id(self):
        with self.assertRaises(HTTPException) as choice:
            list(tool_response_events({"input": "hi", "tools": [{"type": "function", "name": "add"}],
                                       "tool_choice": {"type": "function"}}))
        self.assertEqual(choice.exception.status_code, 400)
        with self.assertRaises(HTTPException) as call_id:
            list(tool_response_events({"input": [{"type": "function_call_output",
                                                   "call_id": "missing", "output": "5"}]}))
        self.assertEqual(call_id.exception.status_code, 400)

    def test_upstream_timeout_emits_failed_event(self):
        def timeout(_request):
            raise TimeoutError()
            yield

        with patch("services.protocol.responses_tool_bridge.stream_chat_completion", timeout):
            events = list(tool_response_events({"input": "hi"}))
        self.assertEqual(events[-1]["type"], "response.failed")
        self.assertEqual(events[-1]["response"]["error"]["code"], "upstream_error")

    def test_custom_tool_roundtrip(self):
        requests = []

        def stream(request):
            requests.append(request)
            if len(requests) == 1:
                yield {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_patch",
                    "function": {"name": "apply_patch", "arguments": "{\"input\":\"*** Begin Patch\"}"}}]}}]}
            else:
                yield {"choices": [{"delta": {"content": "Done"}}]}

        tools = [{"type": "custom", "name": "apply_patch", "description": "Edit files",
                  "format": {"type": "grammar", "syntax": "lark", "definition": "start: \"patch\""}}]
        with patch("services.protocol.responses_tool_bridge.stream_chat_completion", stream):
            events = list(tool_response_events({"input": "Edit", "tools": tools}))
            first = events[-1]["response"]
            call = first["output"][0]
            self.assertEqual(call["type"], "custom_tool_call")
            self.assertEqual(call["input"], "*** Begin Patch")
            self.assertIn("response.custom_tool_call_input.delta", [e["type"] for e in events])
            list(tool_response_events({
                "previous_response_id": first["id"], "tools": tools,
                "input": [{"type": "custom_tool_call_output", "call_id": "call_patch", "output": "Success"}],
            }))
        self.assertEqual(requests[0]["tools"][0]["function"]["parameters"]["required"], ["input"])
        self.assertEqual(requests[1]["messages"][-1]["tool_call_id"], "call_patch")

    def test_namespace_custom_tool(self):
        def stream(request):
            self.assertEqual(request["tools"][0]["function"]["name"], "functions__exec")
            yield {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_exec",
                "function": {"name": "functions__exec", "arguments": "{\"input\":\"pwd\"}"}}]}}]}

        with patch("services.protocol.responses_tool_bridge.stream_chat_completion", stream):
            events = list(tool_response_events({"input": "Run pwd", "tools": [{
                "type": "namespace", "name": "functions", "tools": [
                    {"type": "custom", "name": "exec", "description": "Run command",
                     "format": {"type": "grammar", "syntax": "lark", "definition": "start: \"pwd\""}}
                ],
            }]}))
        call = events[-1]["response"]["output"][0]
        self.assertEqual((call["namespace"], call["name"], call["input"]), ("functions", "exec", "pwd"))

    def test_additional_tools_input(self):
        def stream(request):
            self.assertEqual(request["tools"][0]["function"]["name"], "functions__exec_command")
            self.assertNotIn("justification", request["tools"][0]["function"]["parameters"]["properties"])
            yield {"choices": [{"delta": {"tool_calls": [{"index": 0, "id": "call_run",
                "function": {"name": "functions__exec_command",
                             "arguments": "{\"cmd\":\"pwd\",\"justification\":\"not needed\"}"}}]}}]}

        with patch("services.protocol.responses_tool_bridge.stream_chat_completion", stream):
            result = list(tool_response_events({"input": [
                {"type": "additional_tools", "role": "developer", "tools": [{
                    "type": "namespace", "name": "functions", "tools": [{
                        "type": "function", "name": "exec_command", "description": "Run command",
                        "parameters": {"type": "object", "properties": {
                            "cmd": {"type": "string"}, "justification": {"type": "string"}}},
                    }],
                }]},
                {"role": "user", "content": "Run pwd"},
            ]}))[-1]["response"]
        call = result["output"][0]
        self.assertEqual((call["namespace"], call["name"]), ("functions", "exec_command"))
        self.assertEqual(call["arguments"], '{"cmd": "pwd"}')


if __name__ == "__main__":
    unittest.main()

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from services.protocol.conversation import ConversationRequest, stream_text_deltas
from services.protocol.openai_v1_chat_complete import stream_text_chat_completion
from services.log_service import _protocol_error_response
from services.openai_backend_api import _UPLOAD_BREAKER, _record_upload_result, _upload_breaker_retry_after
from utils.helper import UpstreamHTTPError


class Text429FailoverTests(unittest.TestCase):
    def test_text_stream_exposes_selected_account_to_internal_logger(self) -> None:
        backend = SimpleNamespace(account={"email": "selected@example.test"})
        with patch("services.protocol.openai_v1_chat_complete.stream_text_deltas", return_value=iter(["ok"])):
            chunks = list(stream_text_chat_completion(backend, [], "auto"))

        self.assertEqual(chunks[0]["_account_email"], "selected@example.test")

    def test_upload_429_does_not_replay_on_next_account(self) -> None:
        first = MagicMock(access_token="token-1")

        def events(_backend, **_kwargs):
            raise UpstreamHTTPError("/backend-api/files", 429, "limited", retry_after=45)
            yield

        with (
            patch("services.protocol.conversation.OpenAIBackendAPI", return_value=first),
            patch("services.protocol.conversation.conversation_events", side_effect=events),
            patch("services.protocol.conversation.account_service.cooldown_text_account") as cooldown,
            patch("services.protocol.conversation.account_service.get_text_access_token") as select,
            patch("services.protocol.conversation.account_service.mark_text_used") as mark_used,
        ):
            with self.assertRaises(UpstreamHTTPError) as raised:
                "".join(
                stream_text_deltas(
                    SimpleNamespace(access_token="token-1"),
                    ConversationRequest(model="auto", messages=[{"role": "user", "content": "hi"}]),
                )
            )

        self.assertEqual(raised.exception.status_code, 429)
        cooldown.assert_called_once_with("token-1", 45)
        select.assert_not_called()
        mark_used.assert_not_called()
        first.close.assert_called_once()

    def test_upstream_429_response_preserves_status_and_retry_after(self) -> None:
        response = _protocol_error_response(
            UpstreamHTTPError("/backend-api/files", 429, "limited", retry_after=45),
            502,
            "openai",
        )

        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["retry-after"], "45")

    def test_upload_breaker_opens_after_three_consecutive_429s(self) -> None:
        _UPLOAD_BREAKER.clear()
        for _ in range(3):
            _record_upload_result("token-1", False)

        self.assertGreater(_upload_breaker_retry_after("token-1"), 0)
        _record_upload_result("token-1", True)
        self.assertIsNone(_upload_breaker_retry_after("token-1"))


if __name__ == "__main__":
    unittest.main()

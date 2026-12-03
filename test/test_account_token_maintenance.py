from __future__ import annotations

import base64
import json
import unittest
from types import SimpleNamespace
from datetime import datetime, timedelta, timezone
from threading import RLock
from unittest import mock

from services.account_service import AccountService
from services.protocol.conversation import is_token_invalid_error


class AccountTokenMaintenanceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.service = AccountService.__new__(AccountService)
        self.service._lock = RLock()
        self.service._accounts = {}

    def test_expiring_tokens_exclude_disabled_accounts(self) -> None:
        self.service._accounts = {
            token: {"access_token": token, "refresh_token": "fake-refresh", "status": status}
            for token, status in [("enabled", "正常"), ("disabled", "禁用")]
        }
        with mock.patch.object(self.service, "_token_needs_refresh", return_value=True):
            self.assertEqual(self.service.list_expiring_access_tokens(), ["enabled"])

    def test_upstream_token_expired_is_refreshable(self) -> None:
        self.assertTrue(is_token_invalid_error(
            'chat_requirements_prepare failed: status=401, code="token_expired", '
            'message="Provided authentication token is expired."'
        ))

    def test_failed_oldest_batch_does_not_starve_other_due_accounts(self) -> None:
        now = datetime.now(timezone.utc)
        for index in range(6):
            token = f"fake-{index}"
            self.service._accounts[token] = {
                "access_token": token,
                "refresh_token": "fake-refresh",
                "status": "正常",
                "last_token_refresh_at": (now - timedelta(days=10 - index)).isoformat(),
            }
        first_batch = self.service.list_refresh_token_keepalive_tokens()
        self.assertEqual(first_batch, ["fake-0", "fake-1", "fake-2"])
        for token in first_batch:
            self.service._accounts[token]["last_token_refresh_error_at"] = (
                now - timedelta(hours=7)
            ).isoformat()
        self.assertEqual(
            self.service.list_refresh_token_keepalive_tokens(),
            ["fake-3", "fake-4", "fake-5"],
        )
        for token in first_batch:
            self.service._accounts[token]["last_token_refresh_error_at"] = now.isoformat()
        self.assertTrue(all(
            token not in self.service.list_refresh_token_keepalive_tokens()
            for token in first_batch
        ))


    @staticmethod
    def jwt(claims: dict) -> str:
        payload = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
        return f"e30.{payload}.fake"

    def test_oauth_client_preserves_platform_and_detects_real_codex_claims(self) -> None:
        platform = AccountService._OAUTH_CLIENT_ID
        codex = AccountService._CODEX_OAUTH_CLIENT_ID
        self.assertEqual(self.service._account_oauth_client_id(None), platform)
        self.assertEqual(self.service._account_oauth_client_id({"source_type": "codex"}), platform)
        self.assertEqual(self.service._account_oauth_client_id({"oauth_client_id": codex}), codex)
        for field, value in [("client_id", codex), ("azp", codex), ("aud", [codex])]:
            self.assertEqual(self.service._account_oauth_client_id(
                {"id_token": self.jwt({field: value})}
            ), codex)
        self.assertEqual(self.service._account_oauth_client_id({
            "oauth_client_id": platform, "id_token": self.jwt({"aud": codex})
        }), platform)
        with self.assertRaises(ValueError):
            self.service._account_oauth_client_id({"oauth_client_id": "unknown-client"})

    def test_nested_codex_auth_import_keeps_tokens_and_client(self) -> None:
        item = self.service._prepare_account_payload({"tokens": {
            "access_token": "fake-access", "refresh_token": "fake-refresh",
            "id_token": self.jwt({"aud": AccountService._CODEX_OAUTH_CLIENT_ID}),
            "account_id": "fake-account",
        }})
        self.assertEqual(item["access_token"], "fake-access")
        self.assertEqual(item["refresh_token"], "fake-refresh")
        self.assertEqual(item["account_id"], "fake-account")
        self.assertNotIn("tokens", item)
        self.assertEqual(self.service._account_oauth_client_id(item), AccountService._CODEX_OAUTH_CLIENT_ID)

    def test_refresh_posts_account_client_and_rejects_foreign_endpoint(self) -> None:
        with mock.patch("curl_cffi.requests.Session") as factory, mock.patch(
            "services.proxy_service.proxy_settings.build_session_kwargs", return_value={}
        ):
            session = factory.return_value
            session.post.return_value = SimpleNamespace(
                status_code=200, text="{}", json=lambda: {"access_token": "fake-new"}
            )
            self.service._request_access_token_refresh("fake-refresh", {
                "oauth_client_id": AccountService._CODEX_OAUTH_CLIENT_ID,
                "oauth_token_endpoint": AccountService._OAUTH_TOKEN_URL,
            })
            self.assertEqual(session.post.call_args.kwargs["data"]["client_id"], AccountService._CODEX_OAUTH_CLIENT_ID)
            self.assertEqual(session.post.call_args.args[0], AccountService._OAUTH_TOKEN_URL)
            session.close.assert_called_once()
            factory.reset_mock()
            with self.assertRaises(ValueError):
                self.service._request_access_token_refresh("fake-refresh", {
                    "oauth_token_endpoint": "https://example.invalid/oauth/token"
                })
            factory.assert_not_called()

    def test_session_terminated_does_not_launch_password_login_when_disabled(self) -> None:
        self.service._token_refresh_lock = RLock()
        account = {"access_token": "fake-access", "refresh_token": "fake-refresh",
                   "email": "fake@example.test", "password": "fake-password"}
        with mock.patch.object(self.service, "_get_account_for_token", return_value=("fake-access", account)), mock.patch.object(
            self.service, "_request_access_token_refresh", side_effect=RuntimeError("app_session_terminated")
        ), mock.patch.object(self.service, "_record_token_refresh_error"), mock.patch(
            "services.account_service.config", SimpleNamespace(data={"auto_relogin_on_session_terminated": False})
        ), mock.patch("services.account_service.Thread") as thread:
            self.assertEqual(self.service.refresh_access_token("fake-access", force=True), "fake-access")
            thread.assert_not_called()


    def test_password_fallback_marks_new_tokens_as_platform(self) -> None:
        with mock.patch.object(self.service, "_login_with_password", return_value={
            "ok": True, "access_token": "fake-new", "refresh_token": "fake-refresh"
        }), mock.patch.object(self.service, "_apply_refreshed_tokens", return_value="fake-new") as apply_tokens, mock.patch.object(
            self.service, "update_account"
        ), mock.patch("services.account_service.log_service.add"):
            self.service._password_re_login_thread("fake-old", "fake@example.test", "fake-password", "test")
            token_data = apply_tokens.call_args.args[1]
            self.assertEqual(token_data["oauth_client_id"], AccountService._OAUTH_CLIENT_ID)
            self.assertEqual(token_data["oauth_token_endpoint"], AccountService._OAUTH_TOKEN_URL)


if __name__ == "__main__":
    unittest.main()

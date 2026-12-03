from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.setdefault("CHATGPT2API_AUTH_KEY", "test-auth")

from services.account_service import AccountService
from services.openai_backend_api import OpenAIBackendAPI
from services.storage.json_storage import JSONStorageBackend


class AccountBrowserProfileTests(unittest.TestCase):
    def service(self, directory: str) -> AccountService:
        return AccountService(JSONStorageBackend(Path(directory) / "accounts.json"))

    def test_new_accounts_get_distinct_stable_profiles(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            service = self.service(tmp_dir)
            service.add_accounts(["token-a", "token-b"])

            account_a = service.get_account("token-a")
            account_b = service.get_account("token-b")
            self.assertIsNotNone(account_a)
            self.assertIsNotNone(account_b)
            self.assertNotEqual(account_a["fp"]["oai-device-id"], account_b["fp"]["oai-device-id"])
            self.assertNotEqual(account_a["fp"]["oai-session-id"], account_b["fp"]["oai-session-id"])
            self.assertIn(account_a["fp"]["impersonate"], {
                "chrome150",
                "edge101",
                "firefox147",
                "safari260",
                "safari2601",
            })
            if account_a["fp"]["impersonate"] in {"chrome150", "edge101"}:
                expected_major = "150" if account_a["fp"]["impersonate"] == "chrome150" else "101"
                self.assertIn(f'v="{expected_major}"', account_a["fp"]["sec-ch-ua"])
            else:
                self.assertEqual(account_a["fp"]["sec-ch-ua"], "")

            restarted = self.service(tmp_dir)
            self.assertEqual(account_a["fp"], restarted.get_account("token-a")["fp"])
            self.assertEqual(account_b["fp"], restarted.get_account("token-b")["fp"])

    def test_bootstrap_headers_allow_browsers_without_client_hints(self) -> None:
        for profile in AccountService._BROWSER_PROFILES:
            backend = object.__new__(OpenAIBackendAPI)
            backend.user_agent = profile["user-agent"]
            backend.session = type("SessionStub", (), {"headers": {}})()
            if profile["sec-ch-ua"]:
                backend.session.headers = {
                    "Sec-Ch-Ua": profile["sec-ch-ua"],
                    "Sec-Ch-Ua-Mobile": profile["sec-ch-ua-mobile"],
                    "Sec-Ch-Ua-Platform": profile["sec-ch-ua-platform"],
                }
            headers = backend._bootstrap_headers()
            self.assertEqual(headers["User-Agent"], profile["user-agent"])
            self.assertEqual("Sec-Ch-Ua" in headers, bool(profile["sec-ch-ua"]))

    def test_reimport_preserves_existing_profile(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            service = self.service(tmp_dir)
            service.add_account_items([{"access_token": "token-a", "email": "a@example.test"}])
            original = service.get_account("token-a")["fp"]

            service.add_account_items([{"access_token": "token-a", "email": "new@example.test"}])

            self.assertEqual(original, service.get_account("token-a")["fp"])

    def test_cookie_jars_are_persistent_isolated_and_private(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            service = self.service(tmp_dir)
            service.add_accounts(["token-a", "token-b"])
            with patch("services.openai_backend_api.account_service", service):
                backend_a = OpenAIBackendAPI("token-a")
                backend_a.session.cookies.set("marker", "A", domain=".chatgpt.com", path="/", secure=True)
                backend_a.close()

                backend_b = OpenAIBackendAPI("token-b")
                backend_b.session.cookies.set("marker", "B", domain=".chatgpt.com", path="/", secure=True)
                backend_b.close()

                restored_a = OpenAIBackendAPI("token-a")
                restored_b = OpenAIBackendAPI("token-b")
                self.assertEqual(restored_a.session.cookies.get("marker"), "A")
                self.assertEqual(restored_b.session.cookies.get("marker"), "B")
                restored_a.close()
                restored_b.close()

            self.assertNotIn("browser_cookies", service.list_accounts()[0])
            self.assertEqual(service.get_account("token-a")["browser_cookies"][0]["value"], "A")
            self.assertEqual(service.get_account("token-b")["browser_cookies"][0]["value"], "B")

    def test_existing_account_without_profile_is_backfilled_once(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            storage = JSONStorageBackend(Path(tmp_dir) / "accounts.json")
            storage.save_accounts([{"access_token": "legacy-token", "status": "正常"}])

            first = self.service(tmp_dir)
            first_fp = first.get_account("legacy-token")["fp"]
            second = self.service(tmp_dir)

            self.assertEqual(first_fp, second.get_account("legacy-token")["fp"])


if __name__ == "__main__":
    unittest.main()

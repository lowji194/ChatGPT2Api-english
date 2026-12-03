from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from services.account_service import AccountService
from services.model_service import ModelRoute, ModelUnavailableError
from services.storage.json_storage import JSONStorageBackend


class AccountMaturationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.storage = JSONStorageBackend(Path(self.temp_dir.name) / "accounts.json")
        self.service = AccountService(self.storage)
        self.service.refresh_access_token = lambda token, **_kwargs: token

    @staticmethod
    def old_timestamp(days: int = 31) -> str:
        return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")

    def test_new_account_persists_local_added_time_and_is_quarantined(self) -> None:
        result = self.service.add_account_items([
            {
                "access_token": "new-token",
                "status": "正常",
                "quota": 2,
                "added_at": self.old_timestamp(),
                "created_at": self.old_timestamp(),
            }
        ])

        account = self.service.get_account("new-token")
        public_account = result["items"][0]

        self.assertIsNotNone(account)
        self.assertLess(
            datetime.now(timezone.utc) - AccountService._parse_time(account["added_at"]),
            timedelta(minutes=1),
        )
        self.assertFalse(public_account["is_mature"])
        self.assertTrue(account["maturation_required"])
        self.assertIsNotNone(public_account["usable_at"])
        self.assertNotIn("new-token", self.service._list_ready_candidate_tokens())

    def test_account_becomes_available_after_thirty_days_for_text_and_images(self) -> None:
        self.service.add_account_items([
            {"access_token": "mature-token", "status": "正常", "quota": 2}
        ])
        self.service.update_account(
            "mature-token",
            {"added_at": self.old_timestamp(), "created_at": self.old_timestamp()},
            quiet=True,
        )

        self.assertIn("mature-token", self.service._list_ready_candidate_tokens())
        self.assertEqual(self.service.get_text_access_token(), "mature-token")

    def test_immature_account_cannot_serve_non_anonymous_text_model(self) -> None:
        self.service.add_account_items([
            {"access_token": "new-token", "type": "Pro", "status": "正常"}
        ])

        route = ModelRoute(account_types=frozenset({"Pro"}), allow_anonymous=False)
        with mock.patch(
            "services.model_service.model_catalog_service.route_for_model",
            return_value=route,
        ), self.assertRaises(ModelUnavailableError):
            self.service.get_text_access_token(model="pro-only")

    def test_reimport_does_not_reset_added_time(self) -> None:
        self.service.add_accounts(["token"])
        original = self.service.get_account("token")["added_at"]

        self.service.add_account_items([
            {"access_token": "token", "email": "updated@example.test", "added_at": self.old_timestamp()}
        ])

        account = self.service.get_account("token")
        self.assertEqual(account["added_at"], original)
        self.assertEqual(account["email"], "updated@example.test")

    def test_legacy_created_at_is_migrated_to_added_at(self) -> None:
        self.storage.save_accounts([
            {"access_token": "legacy", "created_at": self.old_timestamp(), "status": "正常"}
        ])

        restarted = AccountService(self.storage)
        account = restarted.get_account("legacy")
        persisted = self.storage.load_accounts()[0]

        self.assertEqual(account["added_at"], account["created_at"])
        self.assertEqual(persisted["added_at"], persisted["created_at"])
        self.assertFalse(account["maturation_required"])
        self.assertFalse(persisted["maturation_required"])
        self.assertTrue(AccountService._is_account_mature(account))

    def test_account_from_before_policy_remains_available_even_if_recent(self) -> None:
        recent = (
            AccountService._ACCOUNT_MATURATION_POLICY_STARTED_AT - timedelta(minutes=1)
        ).strftime("%Y-%m-%d %H:%M:%S")
        self.storage.save_accounts([
            {
                "access_token": "grandfathered",
                "created_at": recent,
                "status": "正常",
                "quota": 2,
            }
        ])

        restarted = AccountService(self.storage)
        restarted.refresh_access_token = lambda token, **_kwargs: token
        account = restarted.get_account("grandfathered")

        self.assertFalse(account["maturation_required"])
        self.assertTrue(AccountService._is_account_mature(account))
        self.assertIn("grandfathered", restarted._list_ready_candidate_tokens())
        self.assertEqual(restarted.get_text_access_token(), "grandfathered")

    def test_account_added_after_policy_is_not_grandfathered_during_migration(self) -> None:
        added_after_policy = (
            AccountService._ACCOUNT_MATURATION_POLICY_STARTED_AT + timedelta(minutes=1)
        ).strftime("%Y-%m-%d %H:%M:%S")
        self.storage.save_accounts([
            {
                "access_token": "post-policy",
                "created_at": added_after_policy,
                "status": "正常",
                "quota": 2,
            }
        ])

        restarted = AccountService(self.storage)
        account = restarted.get_account("post-policy")

        self.assertTrue(account["maturation_required"])
        self.assertFalse(AccountService._is_account_mature(account))
        self.assertNotIn("post-policy", restarted._list_ready_candidate_tokens())


if __name__ == "__main__":
    unittest.main()

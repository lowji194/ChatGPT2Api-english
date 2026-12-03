import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from api import accounts


class ErrorCredentialsExportTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.data_dir = Path(self.directory.name)
        self.path = self.data_dir / "codex_credentials.json"
        self.rows = [
            {"access_token": "error-good", "email": "good@example.com", "status": "异常"},
            {"access_token": "error-no-pass", "email": "nopass@example.com", "status": "异常"},
            {"access_token": "error-no-2fa", "email": "no2fa@example.com", "status": "异常"},
            {"access_token": "error-no-email", "email": None, "status": "异常"},
            {"access_token": "normal-missing", "email": "normal@example.com", "status": "正常"},
        ]
        self.credentials = {
            "good@example.com": {"password": "fixture-pass", "two_factor_secret": "ABCDEFGHIJKLMNOP"},
            "nopass@example.com": {"two_factor_secret": "ABCDEFGHIJKLMNOP"},
            "no2fa@example.com": {"password": "fixture-pass"},
        }
        self.path.write_text(json.dumps(self.credentials), encoding="utf-8")
        self.data_patch = patch("services.config.DATA_DIR", self.data_dir)
        self.data_patch.start()
        self.addCleanup(self.data_patch.stop)

    def test_exports_complete_errors_backs_up_then_removes_all_errors(self):
        deleted = []
        def delete(tokens, expected_status=None):
            self.assertEqual(expected_status, "异常")
            backup = list(self.data_dir.glob("deleted-error-after-export-*.json"))
            self.assertEqual(len(backup), 1)
            self.assertEqual(os.stat(backup[0]).st_mode & 0o777, 0o600)
            snapshots = json.loads(backup[0].read_text())["items"]
            self.assertEqual(len(snapshots), 4)
            self.assertTrue(all(item["account"]["status"] == "异常" for item in snapshots))
            deleted.extend(tokens)
            return {"removed": len(tokens)}
        with patch.object(accounts.account_service, "list_accounts", return_value=self.rows), patch.object(accounts.account_service, "delete_accounts", side_effect=delete):
            result = accounts.export_error_credentials()
        self.assertEqual(result["content"], "good@example.com|fixture-pass|ABCDEFGHIJKLMNOP\n")
        self.assertEqual(result["exported_count"], 1)
        self.assertEqual(result["removed_count"], 4)
        self.assertEqual(set(deleted), {"error-good", "error-no-pass", "error-no-2fa", "error-no-email"})

    def test_missing_corrupt_or_malformed_credential_store_never_deletes(self):
        with patch.object(accounts.account_service, "delete_accounts") as delete, patch.object(accounts.account_service, "list_accounts", return_value=self.rows):
            for value in ("broken", "[]", '{"bad@example.com":null}', '{"good@example.com":{"password":42}}'):
                self.path.write_text(value)
                with self.assertRaises(accounts.HTTPException) as error:
                    accounts.export_error_credentials()
                self.assertEqual(error.exception.status_code, 503)
            self.path.unlink()
            with self.assertRaises(accounts.HTTPException) as error:
                accounts.export_error_credentials()
            self.assertEqual(error.exception.status_code, 503)
            delete.assert_not_called()

    def test_invalid_export_fields_do_not_partially_delete(self):
        self.credentials["good@example.com"]["password"] = "bad|line"
        self.path.write_text(json.dumps(self.credentials))
        with patch.object(accounts.account_service, "delete_accounts") as delete, patch.object(accounts.account_service, "list_accounts", return_value=list(reversed(self.rows))):
            with self.assertRaises(accounts.HTTPException) as error:
                accounts.export_error_credentials()
            self.assertEqual(error.exception.status_code, 409)
            delete.assert_not_called()
        self.assertFalse(list(self.data_dir.glob("deleted-error-after-export-*.json")))

    def test_conditional_delete_keeps_accounts_that_recovered(self):
        from threading import Lock
        from services.account_service import AccountService
        service = AccountService.__new__(AccountService)
        service._lock = Lock()
        service._accounts = {
            "recovered": {"access_token":"recovered", "status":"正常"},
            "error": {"access_token":"error", "status":"异常"},
        }
        service._image_inflight = {}
        service._token_aliases = {}
        service._index = 0
        with patch.object(service, "_save_accounts"), patch.object(service, "_public_account", side_effect=lambda item:item), patch("services.account_service.log_service.add"):
            result = service.delete_accounts(["recovered", "error"], expected_status="异常")
        self.assertEqual(result["removed"], 1)
        self.assertIn("recovered", service._accounts)
        self.assertNotIn("error", service._accounts)
    def test_endpoint_requires_admin_and_does_not_cache_credentials(self):
        endpoint = next(route.endpoint for route in accounts.create_router().routes if route.path == "/api/accounts/export-error-credentials")
        with patch.object(accounts, "require_admin", side_effect=accounts.HTTPException(status_code=401)) as admin, patch.object(accounts, "export_error_credentials") as export:
            with self.assertRaises(accounts.HTTPException):
                asyncio.run(endpoint("Bearer fixture"))
            admin.assert_called_once_with("Bearer fixture")
            export.assert_not_called()
        with patch.object(accounts, "require_admin"), patch.object(accounts, "export_error_credentials", return_value={"content":"", "exported_count":0, "removed_count":0,"items":[]}):
            response = asyncio.run(endpoint("Bearer fixture"))
            self.assertEqual(response.headers["cache-control"], "no-store")


if __name__ == "__main__":
    unittest.main()
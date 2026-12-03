import asyncio
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from api import accounts


class CredentialsImportTests(unittest.TestCase):
    def test_line_validation_and_optional_2fa(self):
        self.assertEqual(accounts.parse_credentials_line(" A@Example.com|pass|abcd efgh ijkl mnop "), ("a@example.com", "pass", "ABCDEFGHIJKLMNOP"))
        self.assertEqual(accounts.parse_credentials_line("a@example.com|pass"), ("a@example.com", "pass", ""))
        self.assertIsNone(accounts.parse_credentials_line("# comment"))
        for line in ("invalid|pass", "a@example.com||", "a@example.com|pass|123456", "a@example.com|pass|a|b"):
            with self.assertRaises(ValueError):
                accounts.parse_credentials_line(line)

    def test_atomic_store_preserves_existing_and_refuses_corruption(self):
        with tempfile.TemporaryDirectory() as directory, patch("services.config.DATA_DIR", Path(directory)), patch.object(accounts.account_service, "update_account_credentials"):
            target = Path(directory) / "codex_credentials.json"
            target.write_text(json.dumps({"old@example.com": {"password": "old", "disabled": True}}))
            self.assertEqual(accounts.save_credentials_map({"new@example.com": {"password": "new", "two_factor_secret": ""}}), 1)
            saved = json.loads(target.read_text())
            self.assertTrue(saved["old@example.com"]["disabled"])
            self.assertEqual(saved["new@example.com"]["password"], "new")
            self.assertEqual(os.stat(target).st_mode & 0o777, 0o600)
            target.write_text("broken")
            with self.assertRaises(ValueError):
                accounts.save_credentials_map({"new@example.com": {"password": "next"}})
            self.assertEqual(target.read_text(), "broken")

    def test_bad_batch_not_partially_saved_and_requires_admin(self):
        router = accounts.create_router()
        endpoint = next(r.endpoint for r in router.routes if r.path == "/api/accounts/credentials" and "POST" in r.methods)
        with patch.object(accounts, "require_admin") as admin, patch.object(accounts, "save_credentials_map") as save:
            with self.assertRaises(accounts.HTTPException) as error:
                asyncio.run(endpoint(accounts.CredentialsUpdateRequest(raw="valid@example.com|pass\ninvalid|pass"), "Bearer test"))
            self.assertEqual(error.exception.status_code, 400)
            admin.assert_called_once_with("Bearer test")
            save.assert_not_called()


if __name__ == "__main__":
    unittest.main()

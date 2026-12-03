import json
import tempfile
import unittest
from pathlib import Path

from services.log_service import LOG_TYPE_ACCOUNT, LOG_TYPE_CALL, LogService, describe_account_error


class AccountActivityLogsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.logs = LogService(self.tmp_path / "logs.jsonl")

    def tearDown(self):
        self.tmp.cleanup()

    def test_separates_call_and_account_logs_and_filters_by_status_and_query(self):
        self.logs.add(LOG_TYPE_CALL, "Text · Completed", {"status": "success", "key_name": "k1"})
        self.logs.add_account_event(
            action="Kiểm tra & đăng nhập",
            status="failed",
            status_label="Sai mật khẩu",
            event_code="wrong_password",
            email="alice@hotmail.com",
            message="Mật khẩu đăng nhập không khớp.",
            source="gpm_sync",
        )
        self.logs.add_account_event(
            action="Khôi phục & đổi mật khẩu",
            status="success",
            status_label="Đã đổi mật khẩu",
            event_code="password_recovered",
            email="alice@hotmail.com",
            message="Đã đăng nhập bằng OTP Hotmail và cập nhật mật khẩu mới.",
            source="gpm_sync",
            extra={"password": "SECRET_SHOULD_BE_STRIPPED", "new_password": "SECRET2"},
        )
        self.logs.add_account_event(
            action="Kiểm tra & đăng nhập",
            status="failed",
            status_label="Khóa tài khoản",
            event_code="account_locked",
            email="bob@hotmail.com",
            message="Tài khoản bị khóa vĩnh viễn.",
            source="gpm_sync",
        )

        call_rows = self.logs.list(type=LOG_TYPE_CALL)
        acct_rows = self.logs.list(type=LOG_TYPE_ACCOUNT)
        self.assertEqual(len(call_rows), 1)
        self.assertEqual(len(acct_rows), 3)

        # Secrets must never leak
        for row in acct_rows:
            self.assertNotIn("password", row["detail"])
            self.assertNotIn("new_password", row["detail"])

        wrong_pw = self.logs.list(type=LOG_TYPE_ACCOUNT, status="wrong_password")
        self.assertEqual(len(wrong_pw), 1)
        self.assertEqual(wrong_pw[0]["detail"]["email"], "alice@hotmail.com")

        bob_rows = self.logs.list(type=LOG_TYPE_ACCOUNT, q="bob@hotmail.com")
        self.assertEqual(len(bob_rows), 1)
        self.assertEqual(bob_rows[0]["detail"]["status_label"], "Khóa tài khoản")

    def test_enriches_legacy_chinese_account_logs(self):
        legacy_line = json.dumps(
            {
                "id": "legacy1",
                "time": "2026-12-03 08:00:00",
                "type": LOG_TYPE_ACCOUNT,
                "summary": "refresh_token 刷新 access_token 失败",
                "detail": {"source": "refresh_token_keepalive", "token": "token:abc", "error": "oauth_refresh_http_401: invalid_grant"},
            },
            ensure_ascii=False,
        )
        self.logs.path.write_text(legacy_line + "\n", encoding="utf-8")
        items = self.logs.list(type=LOG_TYPE_ACCOUNT)
        self.assertEqual(len(items), 1)
        d = items[0]["detail"]
        self.assertEqual(d["status"], "failed")
        self.assertEqual(d["status_label"], "Hết hạn phiên")
        self.assertNotIn("token", d)

    def test_describe_account_error_mappings(self):
        lbl, code, _ = describe_account_error("wrong_password", "")
        self.assertEqual((lbl, code), ("Sai mật khẩu", "wrong_password"))
        lbl2, code2, _ = describe_account_error("", "You do not have an account because it has been deleted or deactivated")
        self.assertEqual((lbl2, code2), ("Khóa tài khoản", "account_locked"))
        lbl3, code3, _ = describe_account_error("hotmail_2fa_required", "")
        self.assertEqual((lbl3, code3), ("Hộp thư bật 2FA", "hotmail_2fa_required"))


if __name__ == "__main__":
    unittest.main()

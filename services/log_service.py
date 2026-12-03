from __future__ import annotations

import hashlib
import json
import itertools
import re
import time
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, StreamingResponse

from services.config import DATA_DIR
from services.protocol.error_response import anthropic_error_response, openai_error_response
from utils.helper import UpstreamHTTPError, anthropic_sse_stream, sse_json_stream
from utils.error_localization import localize_error_message
from services.request_context import get_client_ip

LOG_TYPE_CALL = "call"
LOG_TYPE_ACCOUNT = "account"
INTERNAL_RESPONSE_KEYS = {"_account_email", "_conversation_id"}
ACCOUNT_UPDATE_SUMMARIES = {"Account updated", "更新账号", "Đã cập nhật tài khoản"}
SENSITIVE_DETAIL_KEYS = {
    "password",
    "new_password",
    "old_password",
    "two_factor_secret",
    "mfa_secret",
    "access_token",
    "refresh_token",
    "id_token",
    "session_token",
    "sessionToken",
    "browser_cookies",
    "proxy",
}

ACCOUNT_STATUS_LABEL_MAP = {
    "正常": "Đang hoạt động",
    "限流": "Đang giới hạn",
    "异常": "Cần xử lý",
    "禁用": "Đã vô hiệu hóa",
    "已禁用": "Đã vô hiệu hóa",
    "成功": "Thành công",
    "失败": "Thất bại",
    "跳过": "Đã bỏ qua",
}

_SYSTEM_TEXT_TRANSLATIONS = {
    "正常": "Đang hoạt động",
    "限流": "Đang giới hạn",
    "异常": "Cần xử lý",
    "禁用": "Đã vô hiệu hóa",
    "已禁用": "Đã vô hiệu hóa",
    "成功": "Thành công",
    "失败": "Thất bại",
    "refresh_token 刷新 access_token 失败": "Làm mới phiên tự động thất bại",
    "refresh_token 已刷新 access_token": "Đã làm mới phiên tự động",
    "暂缓标记异常账号": "Tạm hoãn đánh dấu tài khoản cần xử lý",
    "自动移除异常账号": "Đã chuyển tài khoản sang danh sách cần xử lý",
    "账号已停用-标记禁用": "Tài khoản đã bị khóa hoặc vô hiệu hóa",
}

_SOURCE_LABEL_MAP = {
    "refresh_token_keepalive": "Duy trì phiên định kỳ",
    "fetch_remote_info:preflight": "Kiểm tra trước khi gọi",
    "fetch_remote_info:invalid_access_token": "Kiểm tra sau khi phiên hết hạn",
    "refresh_accounts": "Làm mới danh sách tài khoản",
    "manual_relogin": "Đăng nhập lại thủ công",
    "gpm_sync": "Kiểm tra & đồng bộ trình duyệt",
    "gpm_relogin": "Đăng nhập lại qua trình duyệt",
    "proxy_rotation": "Tự động chuyển kết nối mạng",
    "account_update": "Cập nhật từ quản trị",
    "credentials_update": "Cập nhật thông tin đăng nhập",
    "account_import": "Nhập tài khoản",
    "account_delete": "Xóa tài khoản",
    "account_trash": "Chuyển vào thùng rác",
}


def _localize_system_text(value: object) -> object:
    if not isinstance(value, str):
        return value
    text = _SYSTEM_TEXT_TRANSLATIONS.get(value, value)
    text = re.sub(r"^删除\s*(\d+)\s*个账号$", r"Đã xóa \1 tài khoản", text)
    text = re.sub(r"^新增\s*(\d+)\s*个账号，跳过\s*(\d+)\s*个$", r"Đã thêm \1 tài khoản, bỏ qua \2 tài khoản", text)
    return text


def _humanize_source(source: object) -> str:
    raw = str(source or "").strip()
    if not raw:
        return ""
    if raw in _SOURCE_LABEL_MAP:
        return _SOURCE_LABEL_MAP[raw]
    for key, label in _SOURCE_LABEL_MAP.items():
        if raw.startswith(f"{key}:"):
            return label
    return raw


def describe_account_error(error_code: str = "", raw_error: str = "") -> tuple[str, str, str]:
    """Return (status_label, event_code, clean_vietnamese_message) for account errors."""
    code = str(error_code or "").strip().lower()
    raw = str(raw_error or "").strip()
    raw_lc = raw.lower()

    if code == "account_locked" or any(
        marker in raw_lc
        for marker in (
            "account_deactivated",
            "deleted or deactivated",
            "account is deactivated",
            "has been blocked",
            "has been suspended",
            "account_locked",
        )
    ):
        return (
            "Khóa tài khoản",
            "account_locked",
            "Hệ thống OpenAI báo tài khoản đã bị khóa, đình chỉ hoặc vô hiệu hóa.",
        )

    if code == "wrong_password" or any(
        marker in raw_lc
        for marker in (
            "wrong_password",
            "incorrect email address or password",
            "wrong email or password",
            "invalid_password",
            "password_incorrect",
        )
    ):
        return (
            "Sai mật khẩu",
            "wrong_password",
            raw if ("mật khẩu" in raw_lc and len(raw) > 25) else "Mật khẩu đăng nhập ChatGPT không khớp với mật khẩu đã khai báo.",
        )

    if code in {"hotmail_auth_failed", "hotmail_2fa_required", "hotmail_captcha"}:
        labels = {
            "hotmail_auth_failed": "Lỗi hộp thư",
            "hotmail_2fa_required": "Hộp thư bật 2FA",
            "hotmail_captcha": "Hộp thư yêu cầu xác minh",
        }
        return (
            labels.get(code, "Lỗi hộp thư"),
            code,
            raw or "Không thể đăng nhập hộp thư Hotmail để đọc mã OTP khôi phục.",
        )

    if code in {"otp_timeout", "otp_failed", "email_otp_required_no_mailbox_password"}:
        return (
            "Thiếu / Lỗi mã OTP",
            code,
            raw or "Không nhận được mã xác thực OTP gửi về email trong thời gian chờ.",
        )

    if code == "password_reset_failed":
        return (
            "Đổi mật khẩu thất bại",
            code,
            raw or "Đã đăng nhập bằng OTP nhưng chưa hoàn tất việc đặt mật khẩu mới.",
        )

    if code == "missing_2fa_secret":
        return (
            "Thiếu mã 2FA",
            code,
            "Tài khoản yêu cầu mã ứng dụng xác thực nhưng chưa có khóa 2FA được lưu.",
        )

    if code == "missing_credentials":
        return (
            "Thiếu thông tin",
            code,
            "Tài khoản chưa có mật khẩu để thực hiện đăng nhập tự động.",
        )

    if code == "cloudflare_blocked" or "cloudflare" in raw_lc or "just a moment" in raw_lc or "chờ một chút" in raw_lc:
        return (
            "Chờ vượt kiểm tra",
            "cloudflare_blocked",
            "Trang đăng nhập đang tạm giữ ở bước kiểm tra bảo mật, hệ thống sẽ tự thử lại.",
        )

    if "proxycheckfailed" in raw_lc or code == "proxy_check_failed":
        return (
            "Lỗi kết nối mạng",
            "proxy_check_failed",
            "Kết nối mạng hiện tại không vượt qua bước kiểm tra khi mở hồ sơ; hệ thống sẽ tự đổi kết nối dự phòng ở lượt thử lại.",
        )

    if code == "not_logged_in" or raw_lc == "not_logged_in":
        return (
            "Chưa đăng nhập",
            "not_logged_in",
            "Phiên đăng nhập chưa hợp lệ hoặc cần kiểm tra lại thông tin tài khoản.",
        )

    clean = localize_error_message(raw) if raw else "Quá trình xử lý tài khoản không thành công."
    return ("Thất bại", code or "failed", clean)


def _enrich_account_log_item(item: dict[str, Any]) -> dict[str, Any]:
    """Normalize account log fields so both new and legacy rows render richly in UI."""
    if item.get("type") != LOG_TYPE_ACCOUNT:
        return item
    out = dict(item)
    raw_summary = str(out.get("summary") or "").strip()
    detail = dict(out.get("detail") or {})

    if detail.get("action") and detail.get("status_label") and detail.get("message"):
        detail["status"] = str(detail.get("status") or "success")
        if detail.get("source"):
            detail["source"] = _humanize_source(detail["source"])
        out["detail"] = detail
        return out

    email = str(detail.get("email") or detail.get("account_email") or "").strip()
    if not email and isinstance(detail.get("emails"), list) and detail["emails"]:
        preview = [str(e).strip() for e in detail["emails"] if str(e).strip()]
        email = ", ".join(preview[:3]) + (f" (+{len(preview) - 3})" if len(preview) > 3 else "")

    source_raw = str(detail.get("source") or "").strip()
    source_label = _humanize_source(source_raw)
    action = str(detail.get("action") or "")
    status = str(detail.get("status") or "")
    status_label = str(detail.get("status_label") or "")
    event_code = str(detail.get("event_code") or "")
    message = str(detail.get("message") or "")

    summary_localized = str(_localize_system_text(raw_summary) or "")
    if "refresh_token 刷新 access_token 失败" in raw_summary or ("Làm mới" in summary_localized and "thất bại" in summary_localized):
        action = action or "Làm mới phiên"
        status = "failed"
        status_label = "Hết hạn phiên"
        event_code = event_code or "token_refresh_failed"
        err_text = str(detail.get("error") or "").strip()
        if "401" in err_text or "invalid" in err_text.lower() or "revoked" in err_text.lower():
            message = "Không thể gia hạn phiên tự động do phiên cũ đã hết hạn hoặc bị thu hồi; cần đăng nhập lại."
        else:
            message = f"Gia hạn phiên tự động không thành công ({localize_error_message(err_text) or 'lỗi kết nối'})."
    elif "refresh_token 已刷新 access_token" in raw_summary or "Đã làm mới" in summary_localized:
        action = action or "Làm mới phiên"
        status = "success"
        status_label = "Thành công"
        event_code = event_code or "token_refreshed"
        message = "Đã gia hạn phiên đăng nhập tự động thành công."
    elif "暂缓标记异常账号" in raw_summary or "Tạm hoãn" in summary_localized:
        action = action or "Kiểm tra phiên"
        status = "warning"
        status_label = "Cảnh báo"
        event_code = event_code or "deferred_attention"
        message = "Phát hiện lỗi tạm thời khi kiểm tra phiên; tạm giữ trạng thái để theo dõi thêm."
    elif "账号已停用" in raw_summary or "vô hiệu hóa" in summary_localized:
        action = action or "Kiểm tra tài khoản"
        status = "failed"
        status_label = "Khóa tài khoản"
        event_code = event_code or "account_locked"
        message = "Hệ thống OpenAI báo tài khoản đã bị vô hiệu hóa; đã chuyển trạng thái Đã tắt."
    elif "cần xử lý" in summary_localized or "自动移除异常账号" in raw_summary:
        action = action or "Kiểm tra tài khoản"
        status = "failed"
        status_label = "Cần xử lý"
        event_code = event_code or "needs_attention"
        message = "Tài khoản không còn hoạt động bình thường và đã được chuyển sang trạng thái Cần xử lý."
    elif summary_localized.startswith("Đã thêm"):
        action = action or "Nhập / Cập nhật tài khoản"
        added = int(detail.get("added") or 0)
        updated = int(detail.get("updated") or 0)
        restored = int(detail.get("restored") or 0)
        status = "success"
        status_label = "Đã khôi phục" if restored > 0 and added == 0 else ("Đã cập nhật" if updated > 0 and added == 0 else "Đã thêm mới")
        event_code = event_code or "account_imported"
        message = summary_localized
    elif summary_localized.startswith("Đã xóa"):
        action = action or "Xóa tài khoản"
        status = "warning"
        status_label = "Đã xóa"
        event_code = event_code or "account_deleted"
        message = summary_localized
    else:
        action = action or "Hoạt động tài khoản"
        raw_st = str(detail.get("status") or "")
        if raw_st in {"failed", "失败", "异常"}:
            status = "failed"
            status_label = status_label or ACCOUNT_STATUS_LABEL_MAP.get(raw_st, "Thất bại")
        elif raw_st in {"warning", "限流"}:
            status = "warning"
            status_label = status_label or ACCOUNT_STATUS_LABEL_MAP.get(raw_st, "Cảnh báo")
        else:
            status = "success"
            status_label = status_label or ACCOUNT_STATUS_LABEL_MAP.get(raw_st, "Thành công")
        message = message or summary_localized

    detail["email"] = email or "-"
    detail["action"] = action
    detail["status"] = status
    detail["status_label"] = status_label
    detail["event_code"] = event_code
    detail["message"] = message
    if source_label:
        detail["source"] = source_label
    detail.pop("token", None)
    detail.pop("old_token", None)
    detail.pop("new_token", None)

    out["summary"] = message
    out["detail"] = detail
    return out


class LogService:
    def __init__(self, path: Path):
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def _legacy_id(raw_line: str, line_number: int) -> str:
        payload = f"{line_number}:{raw_line}".encode("utf-8", errors="ignore")
        return hashlib.sha1(payload).hexdigest()[:24]

    def _parse_line(self, raw_line: str, line_number: int) -> dict[str, Any] | None:
        try:
            item = json.loads(raw_line)
        except Exception:
            return None
        if not isinstance(item, dict):
            return None
        parsed = dict(item)
        parsed["id"] = str(parsed.get("id") or self._legacy_id(raw_line, line_number))
        return parsed

    @staticmethod
    def _serialize_item(item: dict[str, Any]) -> str:
        return json.dumps(item, ensure_ascii=False, separators=(",", ":"))

    @staticmethod
    def _matches_filters(
        item: dict[str, Any],
        *,
        type: str = "",
        start_date: str = "",
        end_date: str = "",
        status: str = "",
        q: str = "",
    ) -> bool:
        t = str(item.get("time") or "")
        day = t[:10]
        if type and item.get("type") != type:
            return False
        if start_date and day < start_date:
            return False
        if end_date and day > end_date:
            return False
        detail = item.get("detail") if isinstance(item.get("detail"), dict) else {}
        if status:
            st = str(detail.get("status") or "").lower()
            ec = str(detail.get("event_code") or "").lower()
            sl = str(detail.get("status_label") or "").lower()
            target = status.strip().lower()
            if target not in {st, ec} and target not in sl:
                return False
        if q:
            needle = q.strip().lower()
            haystack = " ".join(
                str(v or "")
                for v in (
                    item.get("summary"),
                    detail.get("email"),
                    detail.get("account_email"),
                    detail.get("action"),
                    detail.get("status_label"),
                    detail.get("message"),
                    detail.get("source"),
                )
            ).lower()
            if needle not in haystack:
                return False
        return True

    def add(self, type: str, summary: str = "", detail: dict[str, Any] | None = None, **data: Any) -> None:
        if type == LOG_TYPE_ACCOUNT and str(summary or "").strip() in ACCOUNT_UPDATE_SUMMARIES:
            raw_detail = detail or data
            if not raw_detail.get("message") and not raw_detail.get("action"):
                return
        item = {
            "id": uuid4().hex,
            "time": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "type": type,
            "summary": summary,
            "detail": detail or data,
        }
        with self.path.open("a", encoding="utf-8") as file:
            file.write(self._serialize_item(item) + "\n")

    def add_account_event(
        self,
        *,
        action: str,
        status: str = "success",
        status_label: str = "",
        event_code: str = "",
        email: str = "",
        message: str = "",
        source: str = "",
        extra: dict[str, Any] | None = None,
    ) -> None:
        safe_extra: dict[str, Any] = {}
        if isinstance(extra, dict):
            for k, v in extra.items():
                if str(k) in SENSITIVE_DETAIL_KEYS or str(k).lower() in SENSITIVE_DETAIL_KEYS:
                    continue
                safe_extra[str(k)] = v
        clean_status = status if status in {"success", "warning", "failed"} else "success"
        default_labels = {"success": "Thành công", "warning": "Cảnh báo", "failed": "Thất bại"}
        detail: dict[str, Any] = {
            "email": str(email or "").strip() or "-",
            "action": str(action or "Hoạt động tài khoản").strip(),
            "status": clean_status,
            "status_label": str(status_label or default_labels[clean_status]).strip(),
            "event_code": str(event_code or "").strip(),
            "message": str(message or action or "").strip(),
        }
        if source:
            detail["source"] = _humanize_source(source)
        detail.update(safe_extra)
        self.add(LOG_TYPE_ACCOUNT, detail["message"], detail)

    def list(
        self,
        type: str = "",
        start_date: str = "",
        end_date: str = "",
        limit: int = 500,
        status: str = "",
        q: str = "",
    ) -> list[dict[str, Any]]:
        if not self.path.exists():
            return []
        items: list[dict[str, Any]] = []
        lines = self.path.read_text(encoding="utf-8").splitlines()
        for line_number in range(len(lines) - 1, -1, -1):
            item = self._parse_line(lines[line_number], line_number)
            if item is None:
                continue
            item["summary"] = _localize_system_text(item.get("summary"))
            detail = item.get("detail")
            if isinstance(detail, dict):
                localized_detail = {
                    key: (_localize_system_text(value) if key not in {"request_text", "system_prompt", "user_message", "response_text", "error"} else value)
                    for key, value in detail.items()
                    if key not in SENSITIVE_DETAIL_KEYS
                }
                if detail.get("error"):
                    localized_detail["error"] = localize_error_message(detail.get("error"))
                item["detail"] = localized_detail
            if item.get("type") == LOG_TYPE_ACCOUNT:
                item = _enrich_account_log_item(item)
            if not self._matches_filters(
                item,
                type=type,
                start_date=start_date,
                end_date=end_date,
                status=status,
                q=q,
            ):
                continue
            items.append(item)
            if len(items) >= limit:
                break
        return items

    def delete(self, ids: list[str]) -> dict[str, int]:
        target_ids = {str(item or "").strip() for item in ids if str(item or "").strip()}
        if not self.path.exists() or not target_ids:
            return {"removed": 0}
        lines = self.path.read_text(encoding="utf-8").splitlines()
        kept_lines: list[str] = []
        removed = 0
        for line_number, raw_line in enumerate(lines):
            item = self._parse_line(raw_line, line_number)
            if item is None:
                kept_lines.append(raw_line)
                continue
            if str(item.get("id") or "") in target_ids:
                removed += 1
                continue
            kept_lines.append(self._serialize_item(item))
        content = "\n".join(kept_lines)
        if content:
            content += "\n"
        self.path.write_text(content, encoding="utf-8")
        return {"removed": removed}


log_service = LogService(DATA_DIR / "logs.jsonl")


def _collect_urls(value: object) -> list[str]:
    urls: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "url" and isinstance(item, str):
                urls.append(item)
            elif key == "urls" and isinstance(item, list):
                urls.extend(str(url) for url in item if isinstance(url, str))
            else:
                urls.extend(_collect_urls(item))
    elif isinstance(value, list):
        for item in value:
            urls.extend(_collect_urls(item))
    return urls


def _collect_account_emails(value: object) -> list[str]:
    emails: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {"_account_email", "account_email"} and isinstance(item, str) and item.strip():
                emails.append(item.strip())
            else:
                emails.extend(_collect_account_emails(item))
    elif isinstance(value, list):
        for item in value:
            emails.extend(_collect_account_emails(item))
    return emails


def _collect_conversation_ids(value: object) -> list[str]:
    ids: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "_conversation_id" and isinstance(item, str) and item.strip():
                ids.append(item.strip())
            else:
                ids.extend(_collect_conversation_ids(item))
    elif isinstance(value, list):
        for item in value:
            ids.extend(_collect_conversation_ids(item))
    return ids


def _strip_internal_response_fields(value: object) -> object:
    if isinstance(value, dict):
        return {
            key: _strip_internal_response_fields(item)
            for key, item in value.items()
            if key not in INTERNAL_RESPONSE_KEYS
        }
    if isinstance(value, list):
        return [_strip_internal_response_fields(item) for item in value]
    return value


def _request_excerpt(text: object, limit: int = 6000) -> str:
    value = str(text or "").strip()
    if not value:
        return ""
    if len(value) <= limit:
        return value
    return value[: limit - 1].rstrip() + "…"


def _collect_response_text(value: object) -> list[str]:
    """Collect assistant output without copying unrelated response metadata."""
    texts: list[str] = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key in {"text", "output_text", "response_text"} and isinstance(item, str) and item.strip():
                texts.append(item)
            elif key == "content" and isinstance(item, str) and item.strip():
                texts.append(item)
            elif key in {"choices", "message", "delta", "content", "output", "data", "response_text"}:
                texts.extend(_collect_response_text(item))
    elif isinstance(value, list):
        for item in value:
            texts.extend(_collect_response_text(item))
    return texts


def _response_excerpt(value: object, limit: int = 6000) -> str:
    text = "".join(_collect_response_text(value)).strip()
    if not text:
        return ""
    if len(text) <= limit:
        return text
    return text[: limit - 1].rstrip() + "…"


def _safe_error_metadata(exc: BaseException) -> dict[str, object]:
    metadata: dict[str, object] = {"exception_type": type(exc).__name__}
    status_code = getattr(exc, "status_code", None)
    if isinstance(status_code, int):
        metadata["upstream_status"] = status_code
    context = str(getattr(exc, "context", "") or "").strip()
    if context:
        metadata["upstream_context"] = context[:120]
    retry_after = getattr(exc, "retry_after", None)
    if isinstance(retry_after, int):
        metadata["retry_after"] = retry_after
    metadata["upstream_endpoint"] = context
    metadata["upstream_error_code"] = "rate_limit_exceeded" if status_code == 429 else ""
    metadata["retry_count"] = int(getattr(exc, "retry_count", 0) or 0)
    metadata["account_id"] = str(getattr(exc, "account_id", "") or "")
    metadata["account_status"] = str(getattr(exc, "account_status", "") or "")
    metadata["proxy_id"] = str(getattr(exc, "proxy_id", "") or "")
    metadata["error_category"] = (
        "upstream_rate_limit" if status_code == 429
        else "authentication" if status_code in {401, 403}
        else "network_timeout" if "timed out" in str(exc).lower() or "curl: (28)" in str(exc).lower()
        else "upstream_http" if isinstance(status_code, int)
        else "network"
    )
    return metadata


def _image_error_response(exc: Exception) -> JSONResponse:
    from services.protocol.conversation import public_image_error_message

    message = public_image_error_message(str(exc))
    if "no available image quota" in message.lower():
        return openai_error_response(
            {
                "error": {
                    "message": "no available image quota",
                    "type": "insufficient_quota",
                    "param": None,
                    "code": "insufficient_quota",
                }
            },
            429,
        )
    if hasattr(exc, "to_openai_error") and hasattr(exc, "status_code"):
        return JSONResponse(status_code=int(exc.status_code), content=exc.to_openai_error())
    return openai_error_response(message, 502)


def _protocol_error_response(exc: Exception, status_code: int, sse: str) -> JSONResponse:
    message = str(exc)
    headers = None
    if isinstance(exc, UpstreamHTTPError) and exc.status_code == 429:
        status_code = 429
        message = "Upstream rate limit reached. Retry later."
        if exc.retry_after is not None:
            headers = {"Retry-After": str(exc.retry_after)}
    if sse == "anthropic":
        return anthropic_error_response(message, status_code, headers=headers)
    return openai_error_response(message, status_code, headers=headers)


def _next_item(items):
    try:
        return True, next(items)
    except StopIteration:
        return False, None


@dataclass
class LoggedCall:
    identity: dict[str, object]
    endpoint: str
    model: str
    summary: str
    started: float = field(default_factory=time.time)
    request_text: str = ""
    system_prompt: str = ""
    user_message: str = ""
    request_shape: dict[str, int] | None = None
    client_ip: str = field(default_factory=get_client_ip)
    request_id: str = field(default_factory=lambda: uuid4().hex)

    async def run(self, handler, *args, sse: str = "openai"):
        from services.protocol.conversation import ImageGenerationError

        try:
            result = await run_in_threadpool(handler, *args)
        except ImageGenerationError as exc:
            self.log("Generation failed", status="failed", error=str(exc), account_email=getattr(exc, "account_email", ""),
                     conversation_id=getattr(exc, "conversation_id", ""))
            return _image_error_response(exc)
        except HTTPException as exc:
            self.log("Generation failed", status="failed", error=str(exc.detail))
            raise
        except Exception as exc:
            self.log("Generation failed", status="failed", error=str(exc), account_email=getattr(exc, "account_email", ""),
                     error_metadata=_safe_error_metadata(exc))
            if self.endpoint.startswith("/v1/images"):
                return _image_error_response(exc)
            return _protocol_error_response(exc, 502, sse)

        if isinstance(result, dict):
            self.log("Completed", result)
            response = dict(result)
            response.pop("_account_email", None)
            return response

        sender = anthropic_sse_stream if sse == "anthropic" else sse_json_stream
        try:
            has_first, first = await run_in_threadpool(_next_item, result)
        except ImageGenerationError as exc:
            self.log("Generation failed", status="failed", error=str(exc), account_email=getattr(exc, "account_email", ""),
                     conversation_id=getattr(exc, "conversation_id", ""))
            return _image_error_response(exc)
        except HTTPException as exc:
            self.log("Generation failed", status="failed", error=str(exc.detail))
            raise
        except Exception as exc:
            self.log("Generation failed", status="failed", error=str(exc), account_email=getattr(exc, "account_email", ""),
                     error_metadata=_safe_error_metadata(exc))
            if self.endpoint.startswith("/v1/images"):
                return _image_error_response(exc)
            return _protocol_error_response(exc, 502, sse)
        if not has_first:
            self.log("Streaming completed")
            return StreamingResponse(sender(()), media_type="text/event-stream")
        return StreamingResponse(sender(self.stream(itertools.chain([first], result))), media_type="text/event-stream")

    def stream(self, items):
        urls: list[str] = []
        account_emails: list[str] = []
        conversation_ids: list[str] = []
        response_parts: list[str] = []
        failed = False
        try:
            for item in items:
                urls.extend(_collect_urls(item))
                account_emails.extend(_collect_account_emails(item))
                conversation_ids.extend(_collect_conversation_ids(item))
                response_parts.extend(_collect_response_text(item))
                yield _strip_internal_response_fields(item)
        except Exception as exc:
            failed = True
            self.log(
                "Streaming failed",
                status="failed",
                error=str(exc),
                response_text="".join(response_parts),
                urls=urls,
                account_email=(account_emails[0] if account_emails else getattr(exc, "account_email", "")),
                conversation_id=(conversation_ids[0] if conversation_ids else getattr(exc, "conversation_id", "")),
            )
            if self.endpoint.startswith("/v1/images") and not hasattr(exc, "to_openai_error"):
                from services.protocol.conversation import ImageGenerationError, public_image_error_message

                raise ImageGenerationError(public_image_error_message(str(exc))) from exc
            raise
        finally:
            if not failed:
                self.log("Streaming completed", urls=urls, account_email=account_emails[0] if account_emails else "",
                         conversation_id=conversation_ids[0] if conversation_ids else "", response_text="".join(response_parts))

    def log(self, suffix: str, result: object = None, status: str = "success", error: str = "",
            urls: list[str] | None = None, account_email: str = "", conversation_id: str = "",
            response_text: str = "", error_metadata: dict[str, object] | None = None) -> None:
        detail = {
            "request_id": self.request_id,
            "request_type": self.endpoint,
            "input_image_count": int((self.request_shape or {}).get("image_count") or 0),
            "key_id": self.identity.get("id"),
            "key_name": self.identity.get("name"),
            "role": self.identity.get("role"),
            "endpoint": self.endpoint,
            "model": self.model,
            "started_at": datetime.fromtimestamp(self.started).strftime("%Y-%m-%d %H:%M:%S"),
            "ended_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "duration_ms": int((time.time() - self.started) * 1000),
            "status": status,
        }
        if self.client_ip:
            detail["client_ip"] = self.client_ip
        request_excerpt = _request_excerpt(self.request_text)
        if request_excerpt:
            detail["request_text"] = request_excerpt
        system_excerpt = _request_excerpt(self.system_prompt)
        if system_excerpt:
            detail["system_prompt"] = system_excerpt
        user_excerpt = _request_excerpt(self.user_message)
        if user_excerpt:
            detail["user_message"] = user_excerpt
        if self.request_shape:
            detail["request_shape"] = self.request_shape
        if error:
            detail["error"] = localize_error_message(error)
        if error_metadata:
            detail.update(error_metadata)
        response_excerpt = _response_excerpt({"response_text": response_text}) if response_text else _response_excerpt(result)
        if response_excerpt:
            detail["response_text"] = response_excerpt
        email = str(account_email or "").strip()
        if not email:
            emails = _collect_account_emails(result)
            email = emails[0] if emails else ""
        if email:
            detail["account_email"] = email
        conv_id = str(conversation_id or "").strip()
        if not conv_id:
            conv_ids = _collect_conversation_ids(result)
            conv_id = conv_ids[0] if conv_ids else ""
        if conv_id:
            detail["conversation_id"] = conv_id
        collected_urls = [*(urls or []), *_collect_urls(result)]
        if collected_urls and not self.endpoint.startswith("/v1/search"):
            detail["urls"] = list(dict.fromkeys(collected_urls))
        log_service.add(LOG_TYPE_CALL, f"{self.summary} · {suffix}", detail)

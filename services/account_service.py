from __future__ import annotations

import base64
import json
import secrets
import time
import uuid
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path
from threading import Condition, Lock, Thread
from typing import Any
from urllib.parse import urlencode

from services.config import config
from services.log_service import (
    LOG_TYPE_ACCOUNT,
    describe_account_error,
    log_service,
)
from services.storage.base import StorageBackend
from utils.helper import anonymize_token


_CREDENTIALS_CACHE: dict = {}
_CREDENTIALS_CACHE_MTIME: float = 0.0

def get_codex_credentials_map() -> dict:
    global _CREDENTIALS_CACHE, _CREDENTIALS_CACHE_MTIME
    try:
        from services.config import DATA_DIR
        cred_path = DATA_DIR / "codex_credentials.json"
        if not cred_path.is_file():
            return {}
        mtime = cred_path.stat().st_mtime
        if _CREDENTIALS_CACHE_MTIME != mtime:
            _CREDENTIALS_CACHE = json.loads(cred_path.read_text(encoding="utf-8"))
            _CREDENTIALS_CACHE_MTIME = mtime
        return _CREDENTIALS_CACHE
    except Exception:
        return {}


class AccountService:
    """账号池服务，使用 token -> account 的 dict 保存账号。"""

    _ACCOUNT_MATURATION_SECONDS = 0
    _TRASH_RETENTION = timedelta(days=7)
    # The rule first went live at 10:20 Asia/Ho_Chi_Minh on 2026-10-24.
    # Accounts already present before this instant are permanently grandfathered.
    _ACCOUNT_MATURATION_POLICY_STARTED_AT = datetime(2026, 10, 24, 3, 20, tzinfo=timezone.utc)
    _NEW_ACCOUNT_INVALID_GRACE_SECONDS = 10 * 60
    _INVALID_CONFIRM_SECONDS = 30
    _ACCESS_TOKEN_REFRESH_SKEW_SECONDS = 24 * 60 * 60
    _REFRESH_TOKEN_KEEPALIVE_SECONDS = 3 * 24 * 60 * 60
    _REFRESH_TOKEN_KEEPALIVE_ERROR_BACKOFF_SECONDS = 6 * 60 * 60
    _REFRESH_TOKEN_KEEPALIVE_BATCH_SIZE = 3
    _TOKEN_REFRESH_ERROR_BACKOFF_SECONDS = 5 * 60
    _OAUTH_TOKEN_URL = "https://auth.openai.com/oauth/token"
    _OAUTH_CLIENT_ID = "app_2SKx67EdpoN0G6j64rFvigXD"
    _CODEX_OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann"
    _OAUTH_USER_AGENT = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/145.0.0.0 Safari/537.36"
    )
    # Real released browser versions. One complete profile is selected when an
    # account is created and persisted unchanged for all subsequent requests.
    _BROWSER_PROFILES = (
        {
            "user-agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36"
            ),
            "impersonate": "chrome150",
            "sec-ch-ua": '"Google Chrome";v="150", "Chromium";v="150", "Not_A Brand";v="24"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"macOS"',
            "sec-ch-ua-full-version": '"150.0.0.0"',
            "sec-ch-ua-full-version-list": (
                '"Google Chrome";v="150.0.0.0", '
                '"Chromium";v="150.0.0.0", "Not_A Brand";v="24.0.0.0"'
            ),
            "sec-ch-ua-platform-version": '"26.0.0"',
        },
        {
            "user-agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/101.0.4951.67 Safari/537.36 Edg/101.0.1210.53"
            ),
            "impersonate": "edge101",
            "sec-ch-ua": '"Microsoft Edge";v="101", "Chromium";v="101", "Not_A Brand";v="24"',
            "sec-ch-ua-mobile": "?0",
            "sec-ch-ua-platform": '"Windows"',
            "sec-ch-ua-full-version": '"101.0.1210.53"',
            "sec-ch-ua-full-version-list": (
                '"Microsoft Edge";v="101.0.1210.53", '
                '"Chromium";v="101.0.4951.67", "Not_A Brand";v="24.0.0.0"'
            ),
            "sec-ch-ua-platform-version": '"19.0.0"',
        },
        {
            "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0",
            "impersonate": "firefox147",
            "sec-ch-ua": "",
            "sec-ch-ua-mobile": "",
            "sec-ch-ua-platform": "",
            "sec-ch-ua-full-version": "",
            "sec-ch-ua-full-version-list": "",
            "sec-ch-ua-platform-version": "",
        },
        {
            "user-agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15"
            ),
            "impersonate": "safari260",
            "sec-ch-ua": "",
            "sec-ch-ua-mobile": "",
            "sec-ch-ua-platform": "",
            "sec-ch-ua-full-version": "",
            "sec-ch-ua-full-version-list": "",
            "sec-ch-ua-platform-version": "",
        },
        {
            "user-agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0.1 Safari/605.1.15"
            ),
            "impersonate": "safari2601",
            "sec-ch-ua": "",
            "sec-ch-ua-mobile": "",
            "sec-ch-ua-platform": "",
            "sec-ch-ua-full-version": "",
            "sec-ch-ua-full-version-list": "",
            "sec-ch-ua-platform-version": "",
        },
    )

    # 刷新进度追踪
    _refresh_progress: dict[str, dict] = {}
    _refresh_progress_lock = Lock()
    # 重新登录进度追踪
    _relogin_progress: dict[str, dict] = {}
    _relogin_progress_lock = Lock()

    def __init__(self, storage_backend: StorageBackend):
        self.storage = storage_backend
        self._lock = Lock()
        self._token_refresh_lock = Lock()
        self._image_slot_condition = Condition(self._lock)
        self._index = 0
        self._text_index = 0
        self._text_cooldowns: dict[str, float] = {}
        self._loaded_accounts_need_timestamp_backfill = False
        loaded = self._load_accounts()
        self._trash = {token: item for token, item in loaded.items() if item.get("trashed_at")}
        self._accounts = {token: item for token, item in loaded.items() if not item.get("trashed_at")}
        profiles_changed = False
        for access_token, account in list(self._accounts.items()):
            account, changed = self._ensure_browser_profile(account)
            self._accounts[access_token] = account
            profiles_changed = profiles_changed or changed
        if profiles_changed or self._loaded_accounts_need_timestamp_backfill:
            self._save_accounts()
        self._image_inflight: dict[str, int] = {}
        self._token_aliases: dict[str, str] = {}
        self._cumulative_total = self._load_cumulative_total()
        self.purge_expired_trash()

    def _get_cumulative_file(self) -> Path:
        from services.config import DATA_DIR
        return DATA_DIR / ".cumulative_total"

    def _load_cumulative_total(self) -> int:
        try:
            f = self._get_cumulative_file()
            if f.exists():
                return int(f.read_text().strip())
        except Exception:
            pass
        return len(self._accounts)

    def _save_cumulative_total(self) -> None:
        try:
            self._get_cumulative_file().write_text(str(self._cumulative_total))
        except Exception:
            pass

    @staticmethod
    def _now() -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")

    @staticmethod
    def _decode_jwt_payload(token: str) -> dict:
        try:
            payload = str(token or "").split(".")[1]
            payload += "=" * ((4 - len(payload) % 4) % 4)
            import base64
            import json
            data = json.loads(base64.urlsafe_b64decode(payload.encode("ascii")))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    @staticmethod
    def _parse_time(value: object) -> datetime | None:
        raw = str(value or "").strip()
        if not raw:
            return None
        try:
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except Exception:
            try:
                parsed = datetime.strptime(raw, "%Y-%m-%d %H:%M:%S")
            except Exception:
                return None
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.astimezone(timezone.utc)

    @staticmethod
    def _timestamp_to_iso(value: object) -> str:
        try:
            ts = int(value)
        except (TypeError, ValueError):
            return ""
        tz = timezone(timedelta(hours=8))
        return datetime.fromtimestamp(ts, tz=timezone.utc).astimezone(tz).isoformat()

    def _load_accounts(self) -> dict[str, dict]:
        accounts = self.storage.load_accounts()
        self._loaded_accounts_need_timestamp_backfill = any(
            isinstance(item, dict)
            and bool(item.get("access_token") or item.get("accessToken"))
            and (
                not item.get("added_at")
                or "maturation_required" not in item
            )
            for item in accounts
        )
        return {
            normalized["access_token"]: normalized
            for item in accounts
            if (normalized := self._normalize_account(item)) is not None
        }

    def _save_accounts(self, *, allow_empty: bool = False) -> None:
        snapshot = [*self._accounts.values(), *self._trash.values()]
        if allow_empty and not snapshot and hasattr(self.storage, "save_accounts_allow_empty"):
            self.storage.save_accounts_allow_empty(snapshot)
        else:
            self.storage.save_accounts(snapshot)

    def _purge_expired_trash_locked(self, now: datetime) -> int:
        expired = {
            token: item for token, item in self._trash.items()
            if (trashed_at := self._parse_time(item.get("trashed_at"))) is not None
            and trashed_at + self._TRASH_RETENTION <= now
        }
        if not expired:
            return 0
        for token in expired:
            self._trash.pop(token)
        try:
            self._save_accounts(allow_empty=True)
        except Exception:
            self._trash.update(expired)
            raise
        return len(expired)

    def purge_expired_trash(self) -> int:
        with self._lock:
            return self._purge_expired_trash_locked(datetime.now(timezone.utc))

    def list_trash(self) -> list[dict]:
        with self._lock:
            self._purge_expired_trash_locked(datetime.now(timezone.utc))
            result = []
            for item in self._trash.values():
                trashed_at = self._parse_time(item.get("trashed_at"))
                result.append({
                    "email": item.get("email"),
                    "added_at": item.get("added_at"),
                    "trashed_at": trashed_at.isoformat() if trashed_at else None,
                    "expires_at": (trashed_at + self._TRASH_RETENTION).isoformat() if trashed_at else None,
                })
            return sorted(result, key=lambda item: item["trashed_at"] or "", reverse=True)

    def trash_error_accounts(self, tokens: list[str]) -> int:
        with self._image_slot_condition:
            target_set = {self._resolve_access_token_locked(token) for token in tokens if token}
            moved = {token: self._accounts[token] for token in target_set
                     if self._accounts.get(token, {}).get("status") == "异常"}
            if not moved:
                return 0
            stamp = datetime.now(timezone.utc).isoformat()
            for token, item in moved.items():
                self._trash[token] = {**item, "trashed_at": stamp}
                self._accounts.pop(token)
            try:
                self._save_accounts()
            except Exception:
                for token, item in moved.items():
                    self._trash.pop(token, None)
                    self._accounts[token] = item
                raise
            for token in moved:
                self._image_inflight.pop(token, None)
                self._text_cooldowns.pop(token, None)
            self._token_aliases = {old: new for old, new in self._token_aliases.items()
                                   if old not in moved and new not in moved}
            self._image_slot_condition.notify_all()
            trashed_emails = [str(item.get("email") or "").strip() for item in moved.values() if str(item.get("email") or "").strip()]
            email_label = ", ".join(trashed_emails[:3]) + (f" (+{len(trashed_emails) - 3})" if len(trashed_emails) > 3 else "")
            log_service.add_account_event(
                action="Chuyển vào thùng rác",
                status="warning",
                status_label="Đã đưa vào thùng rác",
                event_code="account_trashed",
                email=email_label or "-",
                message=f"Đã chuyển {len(moved)} tài khoản lỗi vào thùng rác (lưu giữ 7 ngày).",
                source="account_trash",
                extra={"trashed": len(moved), "emails": trashed_emails},
            )
            return len(moved)

    def _find_trash_token_locked(self, item: dict, access_token: str) -> str | None:
        if access_token in self._trash:
            return access_token
        incoming = self._account_identity_keys(item)
        if not incoming:
            return None
        matches = []
        for token, existing in self._trash.items():
            keys = self._account_identity_keys(existing)
            if not incoming.intersection(keys):
                continue
            # Never merge identities with conflicting stable account/user IDs.
            conflict = any(
                (a := {key for key in incoming if key.startswith(prefix)})
                and (b := {key for key in keys if key.startswith(prefix)})
                and not a.intersection(b)
                for prefix in ("account:", "user:")
            )
            if not conflict:
                matches.append(token)
        return matches[0] if len(matches) == 1 else None

    @classmethod
    def _new_browser_profile(cls) -> dict[str, str]:
        browser = dict(secrets.choice(cls._BROWSER_PROFILES))
        return {
            **browser,
            "oai-device-id": str(uuid.uuid4()),
            "oai-session-id": str(uuid.uuid4()),
        }

    @classmethod
    def _ensure_browser_profile(cls, account: dict) -> tuple[dict, bool]:
        result = dict(account)
        raw_fp = result.get("fp")
        current_fp = {str(key).lower(): str(value) for key, value in raw_fp.items()} if isinstance(raw_fp, dict) else {}
        cookies = result.get("browser_cookies")
        normalized_cookies = cookies if isinstance(cookies, list) else []
        changed = current_fp != raw_fp or normalized_cookies != cookies
        result["fp"] = current_fp
        result["browser_cookies"] = normalized_cookies
        return result, changed

    @staticmethod
    def _public_account(account: dict) -> dict:
        result = dict(account)
        result.pop("browser_cookies", None)
        usable_at = AccountService._account_usable_at(result)
        result["usable_at"] = usable_at.isoformat() if usable_at is not None else None
        result["is_mature"] = AccountService._is_account_mature(result)

        email = str(result.get("email") or "").lower().strip()
        if email:
            creds = get_codex_credentials_map()
            if email in creds:
                c = creds[email]
                result["password"] = c.get("password")
                result["two_factor_secret"] = c.get("two_factor_secret")

        return result

    @staticmethod
    def _is_chatgpt_cookie_domain(domain: object) -> bool:
        clean = str(domain or "").strip().lower().lstrip(".")
        return clean == "chatgpt.com" or clean.endswith(".chatgpt.com")

    @classmethod
    def _merge_chatgpt_cookies(
        cls,
        existing: list[dict[str, object]] | object,
        incoming: list[dict[str, object]],
        now: int,
    ) -> list[dict[str, object]]:
        merged: dict[tuple[str, str, str], dict[str, object]] = {}
        base = existing if isinstance(existing, list) else []
        for item in [*base, *incoming]:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "").strip()
            value = str(item.get("value") or "")
            domain = str(item.get("domain") or "").strip().lower()
            path = str(item.get("path") or "/").strip() or "/"
            try:
                expires = int(float(item.get("expires") or 0))
            except (TypeError, ValueError):
                expires = 0
            if not name or not cls._is_chatgpt_cookie_domain(domain) or (expires and expires <= now):
                continue
            merged[(domain, path, name)] = {
                "name": name,
                "value": value,
                "domain": domain,
                "path": path,
                "secure": bool(item.get("secure", True)),
                "expires": expires or None,
            }
        return list(merged.values())

    def merge_browser_cookies(self, access_token: str, cookies: list[dict[str, object]]) -> None:
        if not access_token or not isinstance(cookies, list):
            return
        now = int(time.time())
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(access_token)
            if current is None:
                return
            next_cookies = self._merge_chatgpt_cookies(current.get("browser_cookies"), cookies, now)
            if next_cookies == current.get("browser_cookies"):
                return
            next_account = dict(current)
            next_account["browser_cookies"] = next_cookies
            self._accounts[access_token] = next_account
            self._save_accounts()

    @staticmethod
    def _is_image_account_available(account: dict) -> bool:
        if not isinstance(account, dict):
            return False
        if account.get("status") in {"禁用", "限流", "异常"}:
            return False
        return AccountService._is_account_mature(account) and int(account.get("quota") or 0) > 0

    @classmethod
    def _account_matches_plan_type(cls, account: dict, plan_type: str | None = None) -> bool:
        if not plan_type:
            return True
        normalized_plan = cls._normalize_account_type(plan_type)
        normalized_account = cls._normalize_account_type(account.get("type"))
        if not normalized_plan or not normalized_account:
            return False
        return normalized_plan.lower() == normalized_account.lower()

    @classmethod
    def _account_matches_source_type(cls, account: dict, source_type: str | None = None) -> bool:
        if not source_type:
            return True
        return cls._normalize_source_type(account.get("source_type")) == cls._normalize_source_type(source_type)

    @classmethod
    def _account_matches_any_plan_type(cls, account: dict, plan_types: set[str] | tuple[str, ...] | None = None) -> bool:
        if not plan_types:
            return True
        normalized_account = cls._normalize_account_type(account.get("type"))
        normalized_plans = {
            normalized
            for plan_type in plan_types
            if (normalized := cls._normalize_account_type(plan_type))
        }
        return bool(normalized_account and normalized_account in normalized_plans)

    @staticmethod
    def _normalize_source_type(value: object) -> str:
        return str(value or "web").strip().lower() or "web"

    @staticmethod
    def _normalize_account_type(value: object) -> str | None:
        raw = str(value or "").strip()
        if not raw:
            return None
        key = raw.lower().replace("-", "_").replace(" ", "_")
        compact = key.replace("_", "")
        aliases = {
            "free": "free",
            "plus": "Plus",
            "pro": "Pro",
            "prolite": "ProLite",
            "team": "Team",
            "business": "Team",
            "enterprise": "Enterprise",
        }
        return aliases.get(compact) or aliases.get(key) or raw

    def _search_account_type(self, payload: object) -> str | None:
        if isinstance(payload, dict):
            for key in ("plan_type", "account_plan", "account_type", "subscription_type", "type"):
                plan = self._normalize_account_type(payload.get(key))
                if plan:
                    return plan
            for value in payload.values():
                plan = self._search_account_type(value)
                if plan:
                    return plan
        elif isinstance(payload, list):
            for value in payload:
                plan = self._search_account_type(value)
                if plan:
                    return plan
        return None

    def _normalize_account(self, item: dict) -> dict | None:
        if not isinstance(item, dict):
            return None
        access_token = item.get("access_token") or item.get("accessToken") or ""
        if not access_token:
            return None
        normalized = dict(item)
        normalized.pop("accessToken", None)
        normalized["access_token"] = access_token
        if str(normalized.get("type") or "").strip().lower() == "codex":
            normalized["export_type"] = "codex"
            normalized.pop("type", None)
        normalized["type"] = normalized.get("type") or "free"
        normalized["status"] = normalized.get("status") or "正常"
        normalized["quota"] = max(0, int(normalized.get("quota") if normalized.get("quota") is not None else 0))
        normalized["email"] = normalized.get("email") or None
        normalized["user_id"] = normalized.get("user_id") or None
        normalized["proxy"] = str(normalized.get("proxy") or "").strip()
        source_type = normalized.get("source_type")
        if not source_type and str(normalized.get("export_type") or "").strip().lower() == "codex":
            source_type = "codex"
        normalized["source_type"] = self._normalize_source_type(source_type)
        limits_progress = normalized.get("limits_progress")
        normalized["limits_progress"] = limits_progress if isinstance(limits_progress, list) else []
        normalized["default_model_slug"] = normalized.get("default_model_slug") or None
        normalized["restore_at"] = normalized.get("restore_at") or None
        normalized["success"] = int(normalized.get("success") or 0)
        normalized["fail"] = int(normalized.get("fail") or 0)
        normalized["invalid_count"] = int(normalized.get("invalid_count") or 0)
        normalized["last_used_at"] = normalized.get("last_used_at")
        normalized["last_invalid_at"] = normalized.get("last_invalid_at") or None
        normalized["last_refresh_error"] = normalized.get("last_refresh_error") or None
        normalized["last_refresh_error_at"] = normalized.get("last_refresh_error_at") or None
        normalized["last_token_refresh_at"] = normalized.get("last_token_refresh_at") or None
        normalized["last_token_refresh_error"] = normalized.get("last_token_refresh_error") or None
        normalized["last_token_refresh_error_at"] = normalized.get("last_token_refresh_error_at") or None
        added_at = normalized.get("added_at") or normalized.get("created_at") or AccountService._now()
        normalized["added_at"] = added_at
        # Maturation waiting period disabled: newly added or edited accounts are usable immediately.
        normalized["maturation_required"] = False
        # Keep the older field for API/export compatibility. Both fields describe
        # when the account first entered this local pool and must remain immutable.
        normalized["created_at"] = normalized.get("created_at") or added_at
        return normalized

    @classmethod
    def _account_usable_at(cls, account: dict) -> datetime | None:
        return cls._parse_time(account.get("added_at") or account.get("created_at"))

    @classmethod
    def _is_account_mature(cls, account: dict, now: datetime | None = None) -> bool:
        """Maturation wait disabled: all accounts in the pool are immediately usable."""
        return True

    @staticmethod
    def _jwt_exp(access_token: str) -> int:
        try:
            return int(AccountService._decode_jwt_payload(access_token).get("exp") or 0)
        except (TypeError, ValueError):
            return 0

    @classmethod
    def _token_expires_in(cls, access_token: str) -> int | None:
        exp = cls._jwt_exp(access_token)
        if exp <= 0:
            return None
        return exp - int(time.time())

    @classmethod
    def _token_needs_refresh(cls, access_token: str, *, force: bool = False) -> bool:
        if force:
            return True
        remaining = cls._token_expires_in(access_token)
        return remaining is not None and remaining <= cls._ACCESS_TOKEN_REFRESH_SKEW_SECONDS

    @classmethod
    def _token_issued_at(cls, access_token: str) -> datetime | None:
        try:
            iat = int(cls._decode_jwt_payload(access_token).get("iat") or 0)
        except (TypeError, ValueError):
            return None
        if iat <= 0:
            return None
        return datetime.fromtimestamp(iat, tz=timezone.utc)

    @staticmethod
    def _safe_response_text(response: object, limit: int = 300) -> str:
        try:
            return str(getattr(response, "text", "") or "")[:limit]
        except Exception:
            return ""

    def _resolve_access_token_locked(self, access_token: str) -> str:
        token = str(access_token or "").strip()
        seen: set[str] = set()
        while token and token not in self._accounts and token in self._token_aliases and token not in seen:
            seen.add(token)
            token = self._token_aliases.get(token, token)
        return token

    def resolve_access_token(self, access_token: str) -> str:
        if not access_token:
            return ""
        with self._lock:
            return self._resolve_access_token_locked(access_token)

    def _get_account_for_token(self, access_token: str) -> tuple[str, dict | None]:
        with self._lock:
            resolved = self._resolve_access_token_locked(access_token)
            account = self._accounts.get(resolved)
            return resolved, dict(account) if account else None

    def _record_token_refresh_error(self, access_token: str, event: str, error: str) -> None:
        now = datetime.now(timezone.utc).isoformat()
        with self._lock:
            resolved = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(resolved)
            if current is None:
                return
            next_item = dict(current)
            next_item["last_token_refresh_error"] = str(error or "refresh token failed")
            next_item["last_token_refresh_error_at"] = now
            account = self._normalize_account(next_item)
            if account is not None:
                self._accounts[resolved] = account
                self._save_accounts()
        email_addr = str((account or {}).get("email") or "").strip() if account is not None else ""
        log_service.add_account_event(
            action="Làm mới phiên tự động",
            status="failed",
            status_label="Hết hạn phiên",
            event_code="token_refresh_failed",
            email=email_addr or anonymize_token(access_token),
            message=f"Làm mới phiên đăng nhập thất bại: {str(error or 'phiên đã hết hạn hoặc bị thu hồi')}.",
            source=event,
            extra={"error": str(error or "")},
        )

    def _recent_token_refresh_error(self, account: dict) -> bool:
        last_error_at = self._parse_time(account.get("last_token_refresh_error_at"))
        if last_error_at is None:
            return False
        return (datetime.now(timezone.utc) - last_error_at).total_seconds() < self._TOKEN_REFRESH_ERROR_BACKOFF_SECONDS

    def _recent_refresh_token_keepalive_error(self, account: dict, now: datetime) -> bool:
        last_error_at = self._parse_time(account.get("last_token_refresh_error_at"))
        if last_error_at is None:
            return False
        return (now - last_error_at).total_seconds() < self._REFRESH_TOKEN_KEEPALIVE_ERROR_BACKOFF_SECONDS

    def _refresh_token_keepalive_anchor(self, account: dict) -> datetime | None:
        return (
            self._parse_time(account.get("last_token_refresh_at"))
            or self._token_issued_at(str(account.get("access_token") or ""))
            or self._parse_time(account.get("created_at"))
        )

    def _refresh_token_keepalive_due_at(self, account: dict, now: datetime) -> datetime | None:
        if not str(account.get("refresh_token") or "").strip():
            return None
        if account.get("status") == "禁用":
            return None
        if self._recent_refresh_token_keepalive_error(account, now):
            return None
        anchor = self._refresh_token_keepalive_anchor(account)
        if anchor is None:
            return now
        due_at = anchor + timedelta(seconds=self._REFRESH_TOKEN_KEEPALIVE_SECONDS)
        last_error_at = self._parse_time(account.get("last_token_refresh_error_at"))
        if last_error_at is not None:
            due_at = max(due_at, last_error_at + timedelta(seconds=self._REFRESH_TOKEN_KEEPALIVE_ERROR_BACKOFF_SECONDS))
        return due_at if due_at <= now else None

    @classmethod
    def _account_oauth_client_id(cls, account: dict | None) -> str:
        account = account or {}
        explicit = str(account.get("oauth_client_id") or "").strip()
        if explicit:
            if explicit not in {cls._OAUTH_CLIENT_ID, cls._CODEX_OAUTH_CLIENT_ID}:
                raise ValueError("unsupported oauth client id")
            return explicit
        for key in ("access_token", "id_token"):
            claims = cls._decode_jwt_payload(str(account.get(key) or ""))
            for field in ("client_id", "azp", "aud"):
                value = claims.get(field)
                if value == cls._CODEX_OAUTH_CLIENT_ID or (
                    isinstance(value, list) and cls._CODEX_OAUTH_CLIENT_ID in value
                ):
                    return cls._CODEX_OAUTH_CLIENT_ID
        return cls._OAUTH_CLIENT_ID

    def _request_access_token_refresh(self, refresh_token: str, account: dict | None = None) -> dict[str, str]:
        from curl_cffi import requests
        from services.proxy_service import proxy_settings

        client_id = self._account_oauth_client_id(account)
        token_endpoint = str((account or {}).get("oauth_token_endpoint") or self._OAUTH_TOKEN_URL).strip()
        if token_endpoint != self._OAUTH_TOKEN_URL:
            raise ValueError("unsupported oauth token endpoint")
        session = requests.Session(**proxy_settings.build_session_kwargs(account=account, impersonate="chrome110", verify=True))
        try:
            response = session.post(
                token_endpoint,
                headers={
                    "Accept": "application/json",
                    "Content-Type": "application/x-www-form-urlencoded",
                    "User-Agent": self._OAUTH_USER_AGENT,
                },
                data={
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                    "client_id": client_id,
                },
                timeout=60,
            )
            data = response.json() if response.text else {}
            if response.status_code != 200 or not isinstance(data, dict) or not data.get("access_token"):
                detail = ""
                if isinstance(data, dict):
                    detail = str(data.get("error_description") or data.get("error") or data.get("message") or "")
                detail = detail or self._safe_response_text(response)
                raise RuntimeError(f"oauth_refresh_http_{response.status_code}{': ' + detail if detail else ''}")
            return {
                "access_token": str(data.get("access_token") or "").strip(),
                "refresh_token": str(data.get("refresh_token") or refresh_token).strip(),
                "id_token": str(data.get("id_token") or "").strip(),
            }
        finally:
            session.close()

    def _apply_refreshed_tokens(self, old_access_token: str, token_data: dict, event: str) -> str:
        now = datetime.now(timezone.utc).isoformat()
        with self._image_slot_condition:
            old_token = self._resolve_access_token_locked(old_access_token)
            current = self._accounts.get(old_token)
            if current is None:
                return old_token
            new_token = str(token_data.get("access_token") or old_token).strip()
            if not new_token:
                return old_token

            next_item = dict(current)
            next_item["access_token"] = new_token
            if token_data.get("refresh_token"):
                next_item["refresh_token"] = str(token_data.get("refresh_token") or "").strip()
            if token_data.get("id_token"):
                next_item["id_token"] = str(token_data.get("id_token") or "").strip()
            for key in ("oauth_client_id", "oauth_token_endpoint"):
                if token_data.get(key):
                    next_item[key] = token_data[key]
            next_item["last_token_refresh_at"] = now
            next_item["last_token_refresh_error"] = None
            next_item["last_token_refresh_error_at"] = None
            next_item["invalid_count"] = 0
            next_item["last_invalid_at"] = None
            next_item["last_refresh_error"] = None
            next_item["last_refresh_error_at"] = None

            account = self._normalize_account(next_item)
            if account is None:
                return old_token

            rotated = new_token != old_token
            if rotated:
                self._accounts.pop(old_token, None)
                self._token_aliases[old_token] = new_token
                old_inflight = int(self._image_inflight.pop(old_token, 0))
                if old_inflight:
                    self._image_inflight[new_token] = int(self._image_inflight.get(new_token, 0)) + old_inflight
            self._accounts[new_token] = account
            self._save_accounts()
            self._image_slot_condition.notify_all()

        if rotated or "relogin" in str(event or ""):
            email_addr = str(account.get("email") or "").strip()
            log_service.add_account_event(
                action="Gia hạn phiên đăng nhập",
                status="success",
                status_label="Thành công",
                event_code="token_refreshed",
                email=email_addr or anonymize_token(new_token),
                message="Đã làm mới và lưu phiên đăng nhập hợp lệ.",
                source=event,
                extra={"rotated": rotated},
            )
        return new_token

    def refresh_access_token(self, access_token: str, *, force: bool = False, event: str = "refresh_access_token") -> str:
        if not access_token:
            return ""
        with self._token_refresh_lock:
            resolved_token, account = self._get_account_for_token(access_token)
            if not account:
                return access_token
            active_token = str(account.get("access_token") or resolved_token or access_token)
            if not self._token_needs_refresh(active_token, force=force):
                return active_token
            refresh_token = str(account.get("refresh_token") or "").strip()
            if not refresh_token:
                return active_token
            if not force and self._recent_token_refresh_error(account):
                return active_token
            try:
                token_data = self._request_access_token_refresh(refresh_token, account)
            except Exception as exc:
                error_str = str(exc or "")
                self._record_token_refresh_error(active_token, event, error_str)
                # 如果是 app_session_terminated 错误，尝试密码重新登录
                if "app_session_terminated" in error_str.lower() and config.data.get("auto_relogin_on_session_terminated", True):
                    # 获取账号信息（email, password）
                    email = str(account.get("email") or "").strip()
                    password = str(account.get("password") or "").strip()
                    if email and password:
                        # 创建新线程执行密码重新登录
                        t = Thread(
                            target=self._password_re_login_thread,
                            args=(active_token, email, password, event),
                            daemon=True,
                        )
                        t.start()
                return active_token
            return self._apply_refreshed_tokens(active_token, token_data, event)

    def _relogin_via_gpm(self, email: str) -> dict[str, Any] | None:
        from urllib import error as urllib_error, request as urllib_request

        endpoint = str(os.getenv("FLARESOLVERR_GPM_URL") or "http://127.0.0.1:8191").strip().rstrip("/")
        payload = json.dumps({"email": email, "maxTimeout": 180000}).encode("utf-8")
        req = urllib_request.Request(
            f"{endpoint}/sync-account",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib_request.urlopen(req, timeout=210) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib_error.URLError:
            return None
        sol = data.get("solution") if isinstance(data, dict) else None
        lstat = sol.get("login_status") if isinstance(sol, dict) else None
        if not isinstance(lstat, dict):
            return {"ok": False, "gpm": True, "error_code": "gpm_invalid_response", "error": "Không nhận được phản hồi hợp lệ từ trình duyệt."}
        if lstat.get("logged_in"):
            return {
                "ok": True,
                "gpm": True,
                "recovery_method": str(lstat.get("recovery_method") or ""),
                "password_updated": bool(lstat.get("password_updated")),
                "detail_message": str(lstat.get("detail_message") or ""),
            }
        if lstat.get("dead") or lstat.get("error_code") == "account_locked":
            return {
                "ok": False,
                "gpm": True,
                "error_code": "account_locked",
                "error": "password_verify_failed_403",
                "detail_message": str(lstat.get("detail_message") or lstat.get("reason") or ""),
                "detail": {"error": {"code": "account_deactivated", "message": lstat.get("reason", "")}},
            }
        return {
            "ok": False,
            "gpm": True,
            "error_code": str(lstat.get("error_code") or ""),
            "error": str(lstat.get("reason") or "gpm_relogin_failed"),
            "detail_message": str(lstat.get("detail_message") or ""),
        }

    def _password_re_login_thread(self, access_token: str, email: str, password: str, event: str, progress_id: str | None = None) -> None:
        """密码重新登录线程入口"""
        try:
            gpm_result = self._relogin_via_gpm(email)
            if gpm_result is not None and gpm_result.get("ok"):
                refreshed = self.get_account_by_email(email) or {}
                active_token = str(refreshed.get("access_token") or access_token)
                self.update_account(active_token, {"status": "正常", "needs_attention": False, "error_source": None, "gpm_last_error": None}, quiet=True)
                if gpm_result.get("password_updated"):
                    log_service.add_account_event(
                        action="Khôi phục & đổi mật khẩu",
                        status="success",
                        status_label="Đã đổi mật khẩu",
                        event_code="password_recovered",
                        email=email,
                        message=gpm_result.get("detail_message") or "Đã đăng nhập bằng mã OTP email, tạo mật khẩu mới và cập nhật vào tài khoản.",
                        source=f"{event}:gpm_relogin",
                    )
                else:
                    log_service.add_account_event(
                        action="Đăng nhập lại",
                        status="success",
                        status_label="Thành công",
                        event_code="relogin_success",
                        email=email,
                        message=gpm_result.get("detail_message") or "Đã đăng nhập lại và cập nhật phiên làm việc thành công.",
                        source=f"{event}:gpm_relogin",
                    )
                if progress_id:
                    self.update_relogin_progress(progress_id, access_token, "成功")
                return

            result = gpm_result if gpm_result is not None else self._login_with_password(email, password)
            if result.get("ok"):
                new_access_token = result.get("access_token", "")
                new_refresh_token = result.get("refresh_token", "")
                new_id_token = result.get("id_token", "")

                token_data = {
                    "access_token": new_access_token,
                    "refresh_token": new_refresh_token,
                    "id_token": new_id_token,
                    "oauth_client_id": self._OAUTH_CLIENT_ID,
                    "oauth_token_endpoint": self._OAUTH_TOKEN_URL,
                }
                new_token = self._apply_refreshed_tokens(access_token, token_data, f"{event}:password_relogin")
                self.update_account(new_token, {
                    "source_type": result.get("source_type", "password"),
                    "status": "正常",
                    "needs_attention": False,
                    "error_source": None,
                }, quiet=True)

                log_service.add_account_event(
                    action="Đăng nhập lại",
                    status="success",
                    status_label="Thành công",
                    event_code="relogin_success",
                    email=email,
                    message="Đã đăng nhập lại thành công bằng mật khẩu tài khoản.",
                    source=event,
                )
                if progress_id:
                    self.update_relogin_progress(progress_id, access_token, "成功")
            else:
                error_type = str(result.get("error") or "")
                error_code = str(result.get("error_code") or "")
                detail_msg = str(result.get("detail_message") or "")
                if error_code == "account_locked" or (error_type == "password_verify_failed_403" and isinstance(result.get("detail"), dict) and (result["detail"].get("error") or {}).get("code") == "account_deactivated"):
                    self.update_account(access_token, {
                        "status": "禁用",
                        "quota": 0,
                        "error_source": "account_locked",
                        "gpm_last_error": "account_locked",
                        "needs_attention": True,
                    }, quiet=True)
                    log_service.add_account_event(
                        action="Đăng nhập lại",
                        status="failed",
                        status_label="Khóa tài khoản",
                        event_code="account_locked",
                        email=email,
                        message=detail_msg or "Hệ thống OpenAI báo tài khoản đã bị khóa hoặc vô hiệu hóa vĩnh viễn.",
                        source=f"{event}:gpm_relogin" if result.get("gpm") else event,
                    )
                    if progress_id:
                        self.update_relogin_progress(progress_id, access_token, "禁用", "Tài khoản đã bị khóa / vô hiệu hóa")
                else:
                    status_label, evt_code, clean_msg = describe_account_error(error_code, detail_msg or error_type)
                    self.update_account(access_token, {
                        "status": "异常",
                        "quota": 0,
                        "error_source": evt_code,
                        "gpm_last_error": clean_msg,
                        "needs_attention": True,
                    }, quiet=True)
                    log_service.add_account_event(
                        action="Đăng nhập lại",
                        status="failed",
                        status_label=status_label,
                        event_code=evt_code,
                        email=email,
                        message=clean_msg,
                        source=f"{event}:gpm_relogin" if result.get("gpm") else event,
                    )
                    if progress_id:
                        self.update_relogin_progress(progress_id, access_token, "异常", clean_msg)
        except Exception as exc:
            status_label, evt_code, clean_msg = describe_account_error("", str(exc))
            log_service.add_account_event(
                action="Đăng nhập lại",
                status="failed",
                status_label=status_label,
                event_code=evt_code,
                email=email,
                message=clean_msg,
                source=event,
            )
            self.update_account(access_token, {
                "status": "异常",
                "quota": 0,
                "error_source": evt_code,
                "gpm_last_error": clean_msg,
                "needs_attention": True,
            }, quiet=True)
            if progress_id:
                self.update_relogin_progress(progress_id, access_token, "异常", clean_msg)

    def _login_with_password(self, email: str, password: str) -> dict:
        """通过邮箱+密码登录，返回 {access_token, refresh_token, id_token, ...}"""
        from curl_cffi import requests
        
        # 常量
        auth_base = "https://auth.openai.com"
        platform_oauth_audience = "https://api.openai.com/v1"
        platform_auth0_client = "eyJuYW1lIjoiYXV0aDAtc3BhLWpzIiwidmVyc2lvbiI6IjEuMjEuMCJ9"
        platform_oauth_client_id = self._OAUTH_CLIENT_ID
        platform_oauth_redirect_uri = "https://platform.openai.com/auth/callback"
        user_agent = self._OAUTH_USER_AGENT
        
        # 创建 session
        session_kwargs = {"impersonate": "chrome110", "verify": False}
        proxy = config.get_proxy_settings()
        if proxy:
            session_kwargs["proxy"] = proxy
        session = requests.Session(**session_kwargs)
        
        try:
            device_id = str(uuid.uuid4())
            
            # ─── 方式2: OAuth authorize 流程 ──────────────────────────
            # 使用 Platform Client + PKCE
            
            from utils.pkce import generate_pkce
            code_verifier, code_challenge = generate_pkce()
            
            # ② 发起 OAuth authorize 请求 (使用 Platform Client + PKCE)
            session.cookies.set("oai-did", device_id, domain=".auth.openai.com")
            session.cookies.set("oai-did", device_id, domain="auth.openai.com")
            params = {
                "issuer": auth_base,
                "client_id": platform_oauth_client_id,
                "audience": platform_oauth_audience,
                "redirect_uri": platform_oauth_redirect_uri,
                "device_id": device_id,
                "screen_hint": "login_or_signup",
                "max_age": "0",
                "login_hint": email,
                "scope": "openid profile email offline_access",
                "response_type": "code",
                "response_mode": "query",
                "state": secrets.token_urlsafe(32),
                "nonce": secrets.token_urlsafe(32),
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
                "auth0Client": platform_auth0_client,
            }
            authorize_url = f"{auth_base}/api/accounts/authorize?{urlencode(params)}"
            resp = session.get(
                authorize_url,
                headers={
                    "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
                    "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
                    "user-agent": user_agent,
                    "sec-ch-ua": '"Chromium";v="145", "Google Chrome";v="145", "Not/A)Brand";v="99"',
                    "sec-ch-ua-mobile": "?0",
                    "sec-ch-ua-platform": '"Windows"',
                    "sec-fetch-dest": "document",
                    "sec-fetch-mode": "navigate",
                    "sec-fetch-site": "cross-site",
                    "sec-fetch-user": "?1",
                    "upgrade-insecure-requests": "1",
                    "referer": "https://platform.openai.com/",
                },
                allow_redirects=True,
                timeout=30,
            )
            
            if resp.status_code not in (200, 302):
                return {"ok": False, "error": f"authorize_failed_{resp.status_code}", "detail": {"url": resp.url, "text": resp.text[:500]}}
            
            # 检测最终 URL 是否指向错误页面
            final_url = str(resp.url)
            if "/error" in final_url and "payload=" in final_url:
                from urllib.parse import parse_qs, urlparse
                try:
                    parsed_query = parse_qs(urlparse(final_url).query)
                    error_payload_b64 = parsed_query.get("payload", [""])[0]
                    error_payload_b64 += "=" * ((4 - len(error_payload_b64) % 4) % 4)
                    error_payload = json.loads(base64.b64decode(error_payload_b64))
                    error_code = error_payload.get("errorCode", "")
                    if error_code == "rate_limit_exceeded":
                        return {"ok": False, "error": "rate_limit_exceeded", "detail": error_payload}
                    else:
                        return {"ok": False, "error": f"authorize_error_{error_code}", "detail": error_payload}
                except Exception as e:
                    return {"ok": False, "error": "authorize_redirect_error", "detail": {"url": final_url, "parse_error": str(e)}}
            
            # ③ 提交密码验证
            login_headers = {
                "accept": "application/json",
                "accept-language": "zh-CN,zh;q=0.9",
                "content-type": "application/json",
                "origin": auth_base,
                "priority": "u=1, i",
                "user-agent": user_agent,
                "sec-ch-ua": '"Chromium";v="145", "Google Chrome";v="145", "Not/A)Brand";v="99"',
                "sec-ch-ua-mobile": "?0",
                "sec-ch-ua-platform": '"Windows"',
                "sec-fetch-dest": "empty",
                "sec-fetch-mode": "cors",
                "sec-fetch-site": "same-origin",
                "referer": f"{auth_base}/email-verification",
                "oai-device-id": device_id,
            }
            
            # 添加 sentinel token
            try:
                from utils.sentinel import build_sentinel_token
                sentinel_val, oai_sc_val = build_sentinel_token(session, device_id, "password_verify")
                login_headers["openai-sentinel-token"] = sentinel_val
                if oai_sc_val:
                    session.cookies.set("oai-sc", oai_sc_val, domain=".openai.com")
            except Exception:
                pass
            
            login_resp = session.post(
                f"{auth_base}/api/accounts/password/verify",
                headers=login_headers,
                json={"password": password},
                timeout=30,
            )
            
            login_data = {}
            try:
                login_data = login_resp.json() if login_resp.text else {}
            except Exception:
                pass
            
            if login_resp.status_code != 200:
                error_code = login_data.get("error", {}).get("code", "")
                error_msg = login_data.get("error", {}).get("message", "")
                if error_code == "unsupported_country_region_territory":
                    return {"ok": False, "error": "unsupported_country_region_territory", "detail": login_data}
                elif error_code == "invalid_state":
                    return {"ok": False, "error": "invalid_state", "detail": login_data}
                elif "Invalid credentials" in error_msg or "wrong password" in error_msg.lower():
                    return {"ok": False, "error": "invalid_password", "detail": login_data}
                return {"ok": False, "error": f"password_verify_failed_{login_resp.status_code}", "detail": login_data}
            
            # 获取 authorization code
            continue_url = str(login_data.get("continue_url") or "").strip()
            auth_code = ""
            if continue_url:
                from urllib.parse import parse_qs, urlparse
                parsed_params = parse_qs(urlparse(continue_url).query)
                auth_code = str((parsed_params.get("code") or [""])[0]).strip()
            
            # ─── 处理邮箱 OTP 验证 ──────────────────────────
            if not auth_code:
                page_type = ""
                page_info = login_data.get("page")
                if isinstance(page_info, dict):
                    page_type = str(page_info.get("type") or "")
                
                if page_type == "email_otp_verification":
                    # 需要验证码才能登录，直接标记为账号异常
                    return {"ok": False, "error": "need_verification_code", "detail": login_data}
                else:
                    return {"ok": False, "error": "no_auth_code", "detail": login_data}
            
            # ④ 用 code 换 token (使用 Platform Client + code_verifier)
            platform_base = "https://platform.openai.com"
            token_resp = session.post(
                f"{auth_base}/api/accounts/oauth/token",
                headers={
                    "accept": "*/*",
                    "accept-language": "zh-CN,zh;q=0.9",
                    "auth0-client": platform_auth0_client,
                    "cache-control": "no-cache",
                    "content-type": "application/json",
                    "origin": platform_base,
                    "pragma": "no-cache",
                    "priority": "u=1, i",
                    "referer": f"{platform_base}/",
                    "sec-ch-ua": '"Chromium";v="145", "Google Chrome";v="145", "Not/A)Brand";v="99"',
                    "sec-ch-ua-mobile": "?0",
                    "sec-ch-ua-platform": '"Windows"',
                    "sec-fetch-dest": "empty",
                    "sec-fetch-mode": "cors",
                    "sec-fetch-site": "same-site",
                    "user-agent": user_agent,
                },
                json={
                    "client_id": platform_oauth_client_id,
                    "code_verifier": code_verifier,
                    "grant_type": "authorization_code",
                    "code": auth_code,
                    "redirect_uri": platform_oauth_redirect_uri,
                },
                verify=False,
                timeout=60,
            )
            
            token_data = {}
            try:
                token_data = token_resp.json() if token_resp.text else {}
            except Exception:
                pass
            
            if token_resp.status_code != 200 or not token_data.get("access_token"):
                return {"ok": False, "error": "token_exchange_failed", "detail": token_data}
            
            access_token = str(token_data.get("access_token") or "").strip()
            refresh_token = str(token_data.get("refresh_token") or "").strip()
            id_token = str(token_data.get("id_token") or "").strip()
            
            # ⑤ 用 access_token 获取用户信息
            user_info = {}
            try:
                me_resp = session.get(
                    "https://chatgpt.com/backend-api/me",
                    headers={
                        "accept": "application/json",
                        "authorization": f"Bearer {access_token}",
                        "user-agent": user_agent,
                    },
                    timeout=30,
                )
                if me_resp.status_code == 200:
                    user_info = me_resp.json() if me_resp.text else {}
            except Exception:
                pass
            
            # 解析 JWT payload
            jwt_payload = self._decode_jwt_payload(access_token)
            
            email_from_jwt = str(jwt_payload.get("https://api.openai.com/profile", {}).get("email") or "").strip()
            account_id_from_jwt = str(
                jwt_payload.get("https://api.openai.com/auth", {}).get("chatgpt_account_id") or ""
            ).strip()
            
            account_info = user_info.get("account") if isinstance(user_info.get("account"), dict) else {}
            result = {
                "ok": True,
                "email": email_from_jwt or email,
                "account_id": account_id_from_jwt or account_info.get("account_id", ""),
                "access_token": access_token,
                "refresh_token": refresh_token,
                "id_token": id_token,
                "expires_at": jwt_payload.get("exp"),
                "source_type": "password",
            }
            
            return result
        
        finally:
            session.close()

    def list_expiring_access_tokens(self) -> list[str]:
        with self._lock:
            return [
                token
                for account in self._accounts.values()
                if account.get("status") != "禁用"
                and str(account.get("refresh_token") or "").strip()
                and (token := str(account.get("access_token") or "").strip())
                and self._token_needs_refresh(token)
            ]

    def list_refresh_token_keepalive_tokens(self) -> list[str]:
        now = datetime.now(timezone.utc)
        due_items: list[tuple[datetime, str]] = []
        with self._lock:
            for account in self._accounts.values():
                due_at = self._refresh_token_keepalive_due_at(account, now)
                token = str(account.get("access_token") or "").strip()
                if due_at is not None and token:
                    due_items.append((due_at, token))
        due_items.sort(key=lambda item: item[0])
        return [token for _, token in due_items[: self._REFRESH_TOKEN_KEEPALIVE_BATCH_SIZE]]

    def keepalive_refresh_tokens(self, access_tokens: list[str]) -> dict[str, Any]:
        access_tokens = list(dict.fromkeys(token for token in access_tokens if token))
        if not access_tokens:
            return {"refreshed": 0, "errors": [], "items": self.list_accounts()}

        refreshed = 0
        errors = []
        for access_token in access_tokens:
            before = self.resolve_access_token(access_token)
            after = self.refresh_access_token(before, force=True, event="refresh_token_keepalive")
            account = self.get_account(after)
            if account and str(account.get("last_token_refresh_error") or "").strip():
                errors.append({
                    "token": anonymize_token(before),
                    "error": str(account.get("last_token_refresh_error") or "refresh token failed"),
                })
                continue
            if account:
                refreshed += 1

        return {
            "refreshed": refreshed,
            "errors": errors,
            "items": self.list_accounts(),
            "relogined": 0,
        }

    def list_tokens(self) -> list[str]:
        with self._lock:
            return list(self._accounts)

    def _list_ready_candidate_tokens(
            self,
            excluded_tokens: set[str] | None = None,
            plan_type: str | None = None,
            source_type: str | None = None,
            plan_types: set[str] | tuple[str, ...] | None = None,
    ) -> list[str]:
        excluded = set(excluded_tokens or set())
        return [
            token
            for item in self._accounts.values()
            if self._is_image_account_available(item)
               and self._account_matches_plan_type(item, plan_type)
               and self._account_matches_any_plan_type(item, plan_types)
               and self._account_matches_source_type(item, source_type)
               and (token := item.get("access_token") or "")
               and token not in excluded
        ]

    def _list_available_candidate_tokens(
            self,
            excluded_tokens: set[str] | None = None,
            plan_type: str | None = None,
            source_type: str | None = None,
            plan_types: set[str] | tuple[str, ...] | None = None,
    ) -> list[str]:
        max_concurrency = max(1, int(config.image_account_concurrency or 1))
        return [
            token
            for token in self._list_ready_candidate_tokens(excluded_tokens, plan_type, source_type, plan_types)
            if int(self._image_inflight.get(token, 0)) < max_concurrency
        ]

    def _acquire_next_candidate_token(
            self,
            excluded_tokens: set[str] | None = None,
            plan_type: str | None = None,
            source_type: str | None = None,
            plan_types: set[str] | tuple[str, ...] | None = None,
    ) -> str:
        with self._image_slot_condition:
            while True:
                if not self._list_ready_candidate_tokens(excluded_tokens, plan_type, source_type, plan_types):
                    raise RuntimeError(
                        f"no available {plan_type or source_type or ''} image quota".replace("  ", " ").strip()
                        if plan_type or source_type else "no available image quota"
                    )
                tokens = self._list_available_candidate_tokens(excluded_tokens, plan_type, source_type, plan_types)
                if tokens:
                    access_token = tokens[self._index % len(tokens)]
                    self._index += 1
                    self._image_inflight[access_token] = int(self._image_inflight.get(access_token, 0)) + 1
                    return access_token
                self._image_slot_condition.wait(timeout=1.0)

    def release_image_slot(self, access_token: str) -> None:
        if not access_token:
            return
        with self._image_slot_condition:
            access_token = self._resolve_access_token_locked(access_token)
            current_inflight = int(self._image_inflight.get(access_token, 0))
            if current_inflight <= 1:
                self._image_inflight.pop(access_token, None)
            else:
                self._image_inflight[access_token] = current_inflight - 1
            self._image_slot_condition.notify_all()

    def get_available_access_token(
            self,
            plan_type: str | None = None,
            source_type: str | None = None,
            plan_types: set[str] | tuple[str, ...] | None = None,
    ) -> str:
        """从候选池中获取一个可用的图片生图 token。

        基于本地缓存做初筛，然后通过 fetch_remote_info 做远程验证（token 有效性、配额等）。
        限制最大尝试次数防止 token rotation 导致无限循环。
        """
        max_attempts = 20  # 防止无限循环
        attempted_tokens: set[str] = set()
        for _attempt in range(max_attempts):
            access_token = self._acquire_next_candidate_token(
                excluded_tokens=attempted_tokens,
                plan_type=plan_type,
                source_type=source_type,
                plan_types=plan_types,
            )
            attempted_tokens.add(access_token)
            try:
                account = self.fetch_remote_info(access_token, "get_available_access_token")
            except Exception:
                self.release_image_slot(access_token)
                continue
            # fetch_remote_info 内部可能因 token rotation 导致 access_token 变化，
            # 把新 token 也加入排除列表，防止重复尝试
            resolved = str((account or {}).get("access_token") or "")
            if resolved and resolved != access_token:
                attempted_tokens.add(resolved)
            if (
                    self._is_image_account_available(account or {})
                    and self._account_matches_plan_type(account or {}, plan_type)
                    and self._account_matches_any_plan_type(account or {}, plan_types)
                    and self._account_matches_source_type(account or {}, source_type)
            ):
                return str((account or {}).get("access_token") or access_token)
            self.release_image_slot(access_token)
        raise RuntimeError(
            f"no available {plan_type or source_type or ''} image quota (tried {len(attempted_tokens)} tokens)".replace("  ", " ").strip()
            if plan_type or source_type else f"no available image quota (tried {len(attempted_tokens)} tokens)"
        )

    def get_text_access_token(
            self,
            excluded_tokens: set[str] | None = None,
            model: str = "auto",
    ) -> str:
        excluded = set(excluded_tokens or set())
        requested_model = str(model or "auto").strip() or "auto"
        route = None
        if requested_model != "auto":
            from services.model_service import model_catalog_service

            route = model_catalog_service.route_for_model(requested_model)
        with self._lock:
            now = time.monotonic()
            self._text_cooldowns = {
                token: until for token, until in self._text_cooldowns.items() if until > now
            }
            candidates = [
                account
                for account in self._accounts.values()
                if account.get("status") not in {"禁用", "异常"}
                   and self._is_account_mature(account)
                   and (
                       route is None
                       or self._normalize_account_type(account.get("type")) in route.account_types
                   )
                   and (token := account.get("access_token") or "")
                   and token not in excluded
                   and token not in self._text_cooldowns
            ]
            if not candidates:
                if route is None or route.allow_anonymous:
                    return ""
                from services.model_service import ModelUnavailableError

                raise ModelUnavailableError(
                    f"model {requested_model!r} is not available to any active account"
                )
            by_proxy: dict[str, list[str]] = {}
            for account in candidates:
                by_proxy.setdefault(str(account.get("proxy") or "").strip(), []).append(account["access_token"])
            proxies = list(by_proxy)
            proxy = proxies[self._text_index % len(proxies)]
            access_token = by_proxy[proxy][(self._text_index // len(proxies)) % len(by_proxy[proxy])]
            self._text_index += 1
        return self.refresh_access_token(access_token, event="get_text_access_token") or access_token

    def cooldown_text_account(self, access_token: str, seconds: int | float = 60) -> None:
        """Temporarily remove a rate-limited account from text round-robin."""
        if not access_token:
            return
        duration = max(5.0, min(float(seconds or 60), 300.0))
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            self._text_cooldowns[access_token] = max(
                self._text_cooldowns.get(access_token, 0.0),
                time.monotonic() + duration,
            )

    def mark_text_used(self, access_token: str) -> None:
        if not access_token:
            return
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(access_token)
            if current is None:
                return
            next_item = dict(current)
            next_item["last_used_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            account = self._normalize_account(next_item)
            if account is None:
                return
            self._accounts[access_token] = account
            self._save_accounts()

    def remove_invalid_token(self, access_token: str, event: str, quiet: bool = False) -> bool:
        if access_token:
            self.update_account(
                access_token,
                {
                    "status": "异常",
                    "quota": 0,
                    "error_source": event,
                    "needs_attention": True,
                },
                quiet=quiet,
            )
            acct_obj = self.get_account(access_token) or {}
            email_addr = str(acct_obj.get("email") or "").strip()
            log_service.add_account_event(
                action="Kiểm tra phiên",
                status="failed",
                status_label="Cần xử lý",
                event_code="needs_attention",
                email=email_addr or anonymize_token(access_token),
                message="Phiên đăng nhập không còn hợp lệ; đã chuyển tài khoản sang trạng thái Cần xử lý.",
                source=event,
            )
        return False

    def get_account(self, access_token: str) -> dict | None:
        if not access_token:
            return None
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            account = self._accounts.get(access_token)
            return dict(account) if account else None

    def list_accounts(self) -> list[dict]:
        """返回所有账号的副本，并为每个账号附加当前图片在途数 image_inflight。

        image_inflight 为内存态并发计数(账号正在生成、尚未结束的图片数)。号池空闲时
        若某账号该值持续 > 0，说明其并发槽位泄漏、已被静默排除出调度，可借此在 UI 上诊断。
        """
        with self._lock:
            result = []
            for item in self._accounts.values():
                account = self._public_account(item)
                token = account.get("access_token") or ""
                account["image_inflight"] = int(self._image_inflight.get(token, 0))
                result.append(account)
            return result

    def get_account_by_email(self, email: str) -> dict | None:
        clean_email = str(email or "").strip().lower()
        if not clean_email:
            return None
        with self._lock:
            for item in self._accounts.values():
                if str(item.get("email") or "").strip().lower() == clean_email:
                    return dict(item)
        return None

    def proxy_assignment_snapshot(self) -> list[dict[str, str]]:
        """Return only the fields needed by the managed proxy scheduler."""
        with self._lock:
            return [
                {
                    "access_token": str(item.get("access_token") or ""),
                    "proxy": str(item.get("proxy") or "").strip(),
                    "proxy_managed": bool(item.get("proxy_managed")),
                }
                for item in self._accounts.values()
                if str(item.get("access_token") or "").strip()
            ]

    def apply_proxy_assignments(self, assignments: dict[str, str]) -> int:
        """Persist fixed per-account proxies in one locked storage write."""
        changed = 0
        checked_at = self._now()
        with self._lock:
            for token, proxy_url in assignments.items():
                resolved = self._resolve_access_token_locked(str(token or "").strip())
                account = self._accounts.get(resolved)
                proxy_url = str(proxy_url or "").strip()
                if not account or not proxy_url:
                    continue
                if account.get("proxy") != proxy_url or not account.get("proxy_managed"):
                    account["proxy"] = proxy_url
                    account["proxy_managed"] = True
                    changed += 1
                account["proxy_checked_at"] = checked_at
            if changed:
                self._save_accounts()
        return changed

    def mark_managed_proxies_checked(self, proxy_urls: set[str]) -> None:
        if not proxy_urls:
            return
        checked_at = self._now()
        with self._lock:
            touched = False
            for account in self._accounts.values():
                if account.get("proxy_managed") and str(account.get("proxy") or "").strip() in proxy_urls:
                    account["proxy_checked_at"] = checked_at
                    touched = True
            if touched:
                self._save_accounts()

    def list_limited_tokens(self) -> list[str]:
        with self._lock:
            return [
                token
                for item in self._accounts.values()
                if item.get("status") == "限流"
                   and (token := item.get("access_token") or "")
            ]

    def list_normal_tokens(self) -> list[str]:
        with self._lock:
            return [
                token
                for item in self._accounts.values()
                if item.get("status") == "正常"
                   and (token := item.get("access_token") or "")
            ]

    @staticmethod
    def _account_payload_token(item: dict) -> str:
        return str(item.get("access_token") or item.get("accessToken") or "").strip()

    @classmethod
    def _account_identity_keys(cls, item: dict) -> set[str]:
        """Return stable account identities, including claims embedded in JWTs."""
        if not isinstance(item, dict):
            return set()

        claims: list[dict] = []
        for token_key in ("access_token", "accessToken", "id_token"):
            token = str(item.get(token_key) or "").strip()
            if token:
                decoded = cls._decode_jwt_payload(token)
                if decoded:
                    claims.append(decoded)

        account_ids = [item.get("account_id")]
        user_ids = [item.get("user_id")]
        emails = [item.get("email")]
        for claim in claims:
            account_ids.extend((claim.get("account_id"), claim.get("https://api.openai.com/auth.chatgpt_account_id")))
            auth = claim.get("https://api.openai.com/auth")
            if isinstance(auth, dict):
                account_ids.append(auth.get("chatgpt_account_id"))
            user_ids.append(claim.get("sub"))
            emails.append(claim.get("email"))
            profile = claim.get("https://api.openai.com/profile")
            if isinstance(profile, dict):
                emails.append(profile.get("email"))

        keys: set[str] = set()
        for prefix, values in (("account", account_ids), ("user", user_ids), ("email", emails)):
            for value in values:
                normalized = str(value or "").strip().lower()
                if normalized:
                    keys.add(f"{prefix}:{normalized}")
        return keys

    def _find_duplicate_token_locked(self, item: dict, exclude_token: str = "") -> str | None:
        identities = self._account_identity_keys(item)
        if not identities:
            return None
        for token, existing in self._accounts.items():
            if token != exclude_token and identities.intersection(self._account_identity_keys(existing)):
                return token
        return None

    def _move_runtime_state_locked(self, old_token: str, new_token: str) -> None:
        if not old_token or old_token == new_token:
            return
        self._token_aliases[old_token] = new_token
        old_inflight = int(self._image_inflight.pop(old_token, 0))
        if old_inflight:
            self._image_inflight[new_token] = int(self._image_inflight.get(new_token, 0)) + old_inflight

    @staticmethod
    def _prepare_account_payload(item: dict) -> dict | None:
        if not isinstance(item, dict):
            return None
        payload = dict(item)
        if isinstance(payload.get("tokens"), dict):
            payload.update({key: value for key, value in payload.pop("tokens").items()
                            if key in {"access_token", "refresh_token", "id_token", "account_id"}})
        access_token = AccountService._account_payload_token(payload)
        if not access_token:
            return None
        payload.pop("accessToken", None)
        payload["access_token"] = access_token
        # CPA/Codex 导出文件里的 `type=codex` 是导出格式，不是号池套餐类型。
        if str(payload.get("type") or "").strip().lower() == "codex":
            payload["export_type"] = "codex"
            payload["source_type"] = "codex"
            payload.pop("type", None)
        if str(payload.get("export_type") or "").strip().lower() == "codex":
            payload["source_type"] = "codex"
        if payload.get("plan_type") and not payload.get("type"):
            payload["type"] = str(payload.get("plan_type") or "").strip()
        return payload

    def add_account_items(self, items: list[dict]) -> dict:
        payloads = [
            payload
            for item in items
            if (payload := self._prepare_account_payload(item)) is not None
        ]
        return self._add_account_payloads(payloads)

    def add_accounts(self, tokens: list[str], source_type: str = "web") -> dict:
        tokens = list(dict.fromkeys(token for token in tokens if token))
        if not tokens:
            return {"added": 0, "updated": 0, "skipped": 0, "items": self.list_accounts()}
        return self._add_account_payloads([
            {"access_token": token, "source_type": self._normalize_source_type(source_type)}
            for token in tokens
        ])

    def _add_account_payloads(self, payloads: list[dict]) -> dict:
        deduped: dict[str, dict] = {}
        identities_to_token: dict[str, str] = {}
        batch_aliases: dict[str, str] = {}
        batch_updated = 0
        for payload in payloads:
            if not isinstance(payload, dict):
                continue
            access_token = self._account_payload_token(payload)
            if not access_token:
                continue
            identity_keys = self._account_identity_keys(payload)
            duplicate_token = next((identities_to_token[key] for key in identity_keys if key in identities_to_token), None)
            target_token = duplicate_token or access_token
            if duplicate_token and access_token != target_token:
                batch_aliases[access_token] = target_token
            current = deduped.get(target_token, {})
            if current:
                batch_updated += 1
            deduped[target_token] = {**current, **payload, "access_token": target_token}
            for key in identity_keys:
                identities_to_token[key] = target_token

        if not deduped:
            return {"added": 0, "updated": 0, "skipped": 0, "items": self.list_accounts()}

        with self._lock:
            self._purge_expired_trash_locked(datetime.now(timezone.utc))
            added = 0
            restored = 0
            restored_records = {}
            updated = batch_updated
            for old_token, new_token in batch_aliases.items():
                self._move_runtime_state_locked(old_token, new_token)
            for access_token, payload in deduped.items():
                current = self._accounts.get(access_token)
                duplicate_token = None if current is not None else self._find_duplicate_token_locked(payload, access_token)
                if duplicate_token:
                    current = self._accounts.pop(duplicate_token)
                    self._move_runtime_state_locked(duplicate_token, access_token)
                if current is None:
                    trash_token = self._find_trash_token_locked(payload, access_token)
                    if trash_token:
                        original = self._trash.pop(trash_token)
                        restored_records[trash_token] = (original, access_token)
                        current = dict(original)
                        current.pop("trashed_at", None)
                        restored += 1
                if current is None:
                    added += 1
                    self._cumulative_total += 1
                    self._save_cumulative_total()
                    added_at = self._now()
                    current = {
                        "added_at": added_at,
                        "created_at": added_at,
                        "maturation_required": False,
                    }
                else:
                    updated += 1
                incoming = dict(payload)
                # Pool age starts locally. Imported timestamps must neither spoof
                # a new account's age nor reset an existing account's age.
                incoming.pop("added_at", None)
                incoming.pop("created_at", None)
                incoming.pop("maturation_required", None)
                incoming.pop("trashed_at", None)
                merged = {
                        **current,
                        **incoming,
                        "access_token": access_token,
                        "type": str(incoming.get("type") or current.get("type") or "free"),
                    }
                if current.get("fp"):
                    merged["fp"] = current["fp"]
                if current.get("browser_cookies"):
                    merged["browser_cookies"] = current["browser_cookies"]
                merged, _ = self._ensure_browser_profile(merged)
                account = self._normalize_account(merged)
                if account is not None:
                    self._accounts[access_token] = account
            try:
                self._save_accounts()
            except Exception:
                for old_token, (original, new_token) in restored_records.items():
                    self._accounts.pop(new_token, None)
                    self._trash[old_token] = original
                raise
            items = [self._public_account(item) for item in self._accounts.values()]
            imported_emails = [
                str(p.get("email") or "").strip()
                for p in deduped.values()
                if str(p.get("email") or "").strip()
            ]
            email_label = ", ".join(imported_emails[:3]) + (f" (+{len(imported_emails) - 3})" if len(imported_emails) > 3 else "")
            if restored > 0 and added == 0:
                status_lbl, act_lbl, ev_code = "Đã khôi phục", "Khôi phục tài khoản", "account_restored"
            elif updated > 0 and added == 0:
                status_lbl, act_lbl, ev_code = "Đã cập nhật", "Cập nhật phiên nhập", "account_imported"
            else:
                status_lbl, act_lbl, ev_code = "Đã thêm mới", "Thêm / Nhập tài khoản", "account_added"
            log_service.add_account_event(
                action=act_lbl,
                status="success",
                status_label=status_lbl,
                event_code=ev_code,
                email=email_label or "-",
                message=f"Đã thêm {added} tài khoản mới, cập nhật {updated} tài khoản, khôi phục {restored} tài khoản.",
                source="account_import",
                extra={"added": added, "updated": updated, "restored": restored, "emails": imported_emails},
            )
        return {"added": added, "updated": updated, "restored": restored, "skipped": 0, "items": items}

    def delete_accounts(self, tokens: list[str], expected_status: str | None = None) -> dict:
        target_set = set(token for token in tokens if token)
        if not target_set:
            return {"removed": 0, "items": self.list_accounts()}
        with self._lock:
            target_set = {self._resolve_access_token_locked(token) for token in target_set if token}
            if expected_status is not None:
                target_set = {token for token in target_set if self._accounts.get(token, {}).get('status') == expected_status}
            deleted_emails = [
                str(self._accounts[token].get("email") or "").strip()
                for token in target_set
                if token in self._accounts and str(self._accounts[token].get("email") or "").strip()
            ]
            removed = sum(self._accounts.pop(token, None) is not None for token in target_set)
            for token in target_set:
                self._image_inflight.pop(token, None)
            self._token_aliases = {
                old: new
                for old, new in self._token_aliases.items()
                if old not in target_set and new not in target_set
            }
            if removed:
                if self._accounts:
                    self._index %= len(self._accounts)
                else:
                    self._index = 0
                self._save_accounts()
                email_label = ", ".join(deleted_emails[:3]) + (f" (+{len(deleted_emails) - 3})" if len(deleted_emails) > 3 else "")
                log_service.add_account_event(
                    action="Xóa tài khoản",
                    status="warning",
                    status_label="Đã xóa",
                    event_code="account_deleted",
                    email=email_label or "-",
                    message=f"Đã xóa {removed} tài khoản khỏi hệ thống.",
                    source="account_delete",
                    extra={"removed": removed, "emails": deleted_emails},
                )
            items = [dict(item) for item in self._accounts.values()]
        return {"removed": removed, "items": [self._public_account(item) for item in items]}

    def update_account(self, access_token: str, updates: dict, quiet: bool = False) -> dict | None:
        if not access_token:
            return None
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(access_token)
            if current is None:
                return None
            account = self._normalize_account({**current, **updates, "access_token": access_token})
            if account is None:
                return None
            duplicate_token = self._find_duplicate_token_locked(account, access_token)
            if duplicate_token:
                duplicate = self._accounts.pop(duplicate_token)
                account = self._normalize_account({**duplicate, **account, "access_token": access_token})
                if account is None:
                    return None
                self._move_runtime_state_locked(duplicate_token, access_token)
            self._accounts[access_token] = account
            self._save_accounts()
            if not quiet:
                status_map = {
                    "正常": ("success", "Đang hoạt động"),
                    "限流": ("warning", "Đang giới hạn"),
                    "异常": ("failed", "Cần xử lý"),
                    "禁用": ("warning", "Đã vô hiệu hóa"),
                }
                ev_status, st_label = status_map.get(str(account.get("status") or ""), ("success", "Đã cập nhật"))
                changed_parts = []
                if "status" in updates and updates.get("status") != current.get("status"):
                    changed_parts.append(f"trạng thái -> {st_label}")
                if "quota" in updates and updates.get("quota") != current.get("quota"):
                    changed_parts.append(f"hạn mức -> {updates.get('quota')}")
                if "type" in updates and updates.get("type") != current.get("type"):
                    changed_parts.append(f"gói -> {updates.get('type')}")
                if "proxy" in updates and updates.get("proxy") != current.get("proxy"):
                    changed_parts.append("cập nhật kết nối mạng")
                if "password" in updates:
                    changed_parts.append("cập nhật mật khẩu")
                if "two_factor_secret" in updates:
                    changed_parts.append("cập nhật mã 2FA")
                if changed_parts:
                    log_service.add_account_event(
                        action="Cập nhật tài khoản",
                        status=ev_status,
                        status_label="Đã cập nhật" if not ("status" in updates and updates.get("status") != current.get("status")) else st_label,
                        event_code="account_updated",
                        email=str(account.get("email") or "").strip(),
                        message="Đã cập nhật thông tin tài khoản (" + ", ".join(changed_parts) + ").",
                        source="account_update",
                    )
            return self._public_account(account)
        return None

    def update_account_credentials(self, email: str, password: str | None = None, two_factor_secret: str | None = None) -> bool:
        clean_email = str(email or "").lower().strip()
        if not clean_email:
            return False
        with self._lock:
            changed = False
            for token, item in self._accounts.items():
                item_email = str(item.get("email") or "").lower().strip()
                if item_email == clean_email:
                    if password is not None and item.get("password") != password:
                        item["password"] = password
                        changed = True
                    if two_factor_secret is not None and item.get("two_factor_secret") != two_factor_secret:
                        item["two_factor_secret"] = two_factor_secret
                        changed = True
            if changed:
                self._save_accounts()
            return changed

    def sync_gpm_profile(
        self,
        email: str,
        gpm_profile_id: str,
        gpm_profile_name: str,
        fp_updates: dict[str, str] | None = None,
        browser_cookies: list[dict[str, object]] | None = None,
        logged_in: bool = False,
        new_access_token: str = "",
        last_error: str = "",
        new_password: str = "",
        error_code: str = "",
        account_locked: bool = False,
        recovery_method: str = "",
        detail_message: str = "",
    ) -> dict | None:
        """Persist GPMLogin profile binding, fingerprint headers, verified cookies, and detailed state logs."""
        clean_email = str(email or "").lower().strip()
        if not clean_email:
            return None
        now_ts = int(time.time())
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        pending_log: dict[str, Any] | None = None

        with self._lock:
            target_token = None
            current = None
            for token, item in self._accounts.items():
                if str(item.get("email") or "").lower().strip() == clean_email:
                    target_token = token
                    current = item
                    break
            if target_token is None or current is None:
                return None

            prev_status = str(current.get("status") or "")
            prev_err = str(current.get("gpm_last_error") or "")
            next_item = dict(current)
            if gpm_profile_id:
                next_item["gpm_profile_id"] = str(gpm_profile_id).strip()
            if gpm_profile_name:
                next_item["gpm_profile_name"] = str(gpm_profile_name).strip()
            next_item["gpm_last_attempt_at"] = stamp

            existing_fp = dict(next_item.get("fp")) if isinstance(next_item.get("fp"), dict) else {}
            if isinstance(fp_updates, dict):
                for key, val in fp_updates.items():
                    clean_val = str(val or "").strip()
                    if clean_val:
                        existing_fp[str(key).lower()] = clean_val
            next_item["fp"] = existing_fp

            clean_new_pw = str(new_password or "").strip()
            pw_changed = False
            if logged_in and len(clean_new_pw) >= 8:
                pw_changed = next_item.get("password") != clean_new_pw
                next_item["password"] = clean_new_pw

            if logged_in:
                next_item["gpm_synced_at"] = stamp
                next_item["gpm_last_error"] = None
                next_item["needs_attention"] = False
                next_item["error_source"] = None
                if prev_status == "异常":
                    next_item["status"] = "正常"
                if isinstance(browser_cookies, list) and browser_cookies:
                    next_item["browser_cookies"] = self._merge_chatgpt_cookies(
                        next_item.get("browser_cookies"),
                        browser_cookies,
                        now_ts,
                    )
                method = str(recovery_method or "").strip().lower()
                if pw_changed or "password_reset" in method or "otp_settings" in method:
                    pending_log = {
                        "action": "Khôi phục & đổi mật khẩu",
                        "status": "success",
                        "status_label": "Đã đổi mật khẩu",
                        "event_code": "password_recovered",
                        "email": clean_email,
                        "message": str(detail_message or "Phát hiện sai mật khẩu; đã đăng nhập bằng mã OTP email, tạo mật khẩu mới và cập nhật vào tài khoản thành công."),
                        "source": "gpm_sync",
                    }
                elif prev_status == "异常" or prev_err or method in {"direct_password", "hotmail_otp_login"}:
                    pending_log = {
                        "action": "Đăng nhập & đồng bộ phiên",
                        "status": "success",
                        "status_label": "Thành công",
                        "event_code": "session_synced",
                        "email": clean_email,
                        "message": str(detail_message or "Đã đăng nhập lại thành công và đồng bộ phiên trình duyệt mới nhất."),
                        "source": "gpm_sync",
                    }
            else:
                st_label, evt_code, clean_msg = describe_account_error(error_code, detail_message or last_error)
                next_item["gpm_last_error"] = clean_msg
                next_item["error_source"] = evt_code
                next_item["needs_attention"] = True
                if account_locked or evt_code == "account_locked":
                    next_item["status"] = "禁用"
                    next_item["quota"] = 0
                elif evt_code in {"wrong_password", "hotmail_auth_failed", "hotmail_2fa_required", "missing_2fa_secret", "password_reset_failed"}:
                    next_item["status"] = "异常"
                pending_log = {
                    "action": "Kiểm tra & đăng nhập",
                    "status": "warning" if evt_code == "cloudflare_blocked" else "failed",
                    "status_label": st_label,
                    "event_code": evt_code,
                    "email": clean_email,
                    "message": clean_msg,
                    "source": "gpm_sync",
                }

            active_token = target_token
            clean_new_token = str(new_access_token or "").strip()
            if (
                logged_in
                and clean_new_token
                and clean_new_token != target_token
                and clean_new_token not in self._accounts
            ):
                self._accounts.pop(target_token)
                self._move_runtime_state_locked(target_token, clean_new_token)
                next_item["access_token"] = clean_new_token
                active_token = clean_new_token

            normalized = self._normalize_account(next_item)
            if normalized is None:
                return None
            self._accounts[active_token] = normalized
            self._save_accounts()
            public = self._public_account(normalized)

        if pending_log:
            log_service.add_account_event(**pending_log)
        return public

    def _record_refresh_success(self, access_token: str) -> None:
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(access_token)
            if current is None:
                return
            next_item = dict(current)
            next_item["invalid_count"] = 0
            next_item["last_invalid_at"] = None
            next_item["last_refresh_error"] = None
            next_item["last_refresh_error_at"] = None
            account = self._normalize_account(next_item)
            if account is not None:
                self._accounts[access_token] = account

    def _should_defer_invalid_token(self, account: dict | None, now: datetime) -> bool:
        if not isinstance(account, dict):
            return False
        created_at = self._parse_time(account.get("created_at"))
        if created_at is not None and (now - created_at).total_seconds() < self._NEW_ACCOUNT_INVALID_GRACE_SECONDS:
            return True
        last_invalid_at = self._parse_time(account.get("last_invalid_at"))
        invalid_count = int(account.get("invalid_count") or 0)
        if invalid_count <= 1:
            return True
        if last_invalid_at is not None and (now - last_invalid_at).total_seconds() < self._INVALID_CONFIRM_SECONDS:
            return True
        return False

    def _record_invalid_token_seen(
        self,
        access_token: str,
        event: str,
        error: str,
        defer_invalid_removal: bool = True,
    ) -> bool:
        now = datetime.now(timezone.utc)
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(access_token)
            if current is None:
                return True
            should_defer = defer_invalid_removal and self._should_defer_invalid_token(current, now)
            next_item = dict(current)
            next_item["invalid_count"] = int(next_item.get("invalid_count") or 0) + 1
            next_item["last_invalid_at"] = now.isoformat()
            next_item["last_refresh_error"] = str(error or "invalid access token")
            next_item["last_refresh_error_at"] = now.isoformat()
            account = self._normalize_account(next_item)
            if account is not None:
                self._accounts[access_token] = account
                self._save_accounts()
            if should_defer:
                log_service.add_account_event(
                    action="Kiểm tra phiên",
                    status="warning",
                    status_label="Cảnh báo",
                    event_code="deferred_attention",
                    email=str(current.get("email") or "").strip() or anonymize_token(access_token),
                    message="Phiên kiểm tra tạm thời không ổn định; hệ thống đang theo dõi trước khi đánh dấu lỗi.",
                    source=event,
                )
                return False
        return True

    def mark_image_result(self, access_token: str, success: bool) -> dict | None:
        if not access_token:
            return None
        self.release_image_slot(access_token)
        with self._lock:
            access_token = self._resolve_access_token_locked(access_token)
            current = self._accounts.get(access_token)
            if current is None:
                return None
            next_item = dict(current)
            next_item["last_used_at"] = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            if success:
                next_item["success"] = int(next_item.get("success") or 0) + 1
                next_item["quota"] = max(0, int(next_item.get("quota") or 0) - 1)
                if next_item["quota"] == 0:
                    next_item["status"] = "限流"
                    next_item["restore_at"] = next_item.get("restore_at") or None
                elif next_item.get("status") == "限流":
                    next_item["status"] = "正常"
            else:
                next_item["fail"] = int(next_item.get("fail") or 0) + 1
            account = self._normalize_account(next_item)
            if account is None:
                return None
            self._accounts[access_token] = account
            self._save_accounts()
            return dict(account)
        return None

    def fetch_remote_info(
        self,
        access_token: str,
        event: str = "fetch_remote_info",
        defer_invalid_removal: bool = True,
    ) -> dict[str, Any] | None:
        if not access_token:
            raise ValueError("access_token is required")

        active_token = self.refresh_access_token(access_token, event=f"{event}:preflight") or access_token
        try:
            from services.openai_backend_api import InvalidAccessTokenError, OpenAIBackendAPI
            backend = OpenAIBackendAPI(active_token)
            try:
                result = backend.get_user_info()
            finally:
                backend.close()
        except InvalidAccessTokenError as exc:
            refreshed_token = self.refresh_access_token(active_token, force=True, event=f"{event}:invalid_access_token")
            if refreshed_token and refreshed_token != active_token:
                try:
                    backend = OpenAIBackendAPI(refreshed_token)
                    try:
                        result = backend.get_user_info()
                    finally:
                        backend.close()
                except InvalidAccessTokenError as retry_exc:
                    if self._record_invalid_token_seen(
                        refreshed_token,
                        event,
                        str(retry_exc),
                        defer_invalid_removal=defer_invalid_removal,
                    ):
                        self.remove_invalid_token(refreshed_token, event)
                    raise
                active_token = refreshed_token
            else:
                if self._record_invalid_token_seen(
                    active_token,
                    event,
                    str(exc),
                    defer_invalid_removal=defer_invalid_removal,
                ):
                    self.remove_invalid_token(active_token, event)
                raise
        self._record_refresh_success(active_token)
        return self.update_account(active_token, result)

    # ---- 刷新进度追踪 ----

    def init_refresh_progress(self, progress_id: str, total: int) -> None:
        """初始化刷新进度记录。"""
        with self._refresh_progress_lock:
            self._refresh_progress[progress_id] = {
                "total": total,
                "processed": 0,
                "done": False,
                "error": None,
                "status_counts": {"正常": 0, "限流": 0, "异常": 0, "禁用": 0},
                "total_quota": 0,
            }

    def update_refresh_progress(self, progress_id: str, token: str) -> None:
        """刷新单个账号后，更新进度计数。"""
        account = self.get_account(token)
        status = str(account.get("status") or "正常").strip() if account else "正常"
        quota = max(0, int(account.get("quota") or 0)) if account else 0

        with self._refresh_progress_lock:
            progress = self._refresh_progress.get(progress_id)
            if progress is None:
                return
            progress["processed"] += 1
            progress["status_counts"][status] = progress["status_counts"].get(status, 0) + 1
            progress["total_quota"] += quota

    def finish_refresh_progress(self, progress_id: str, result: dict | None = None, error: str | None = None) -> None:
        """标记刷新完成。"""
        with self._refresh_progress_lock:
            progress = self._refresh_progress.get(progress_id)
            if progress is None:
                return
            progress["done"] = True
            progress["result"] = result
            if error:
                progress["error"] = error

    def get_refresh_progress(self, progress_id: str) -> dict | None:
        """查询刷新进度。"""
        with self._refresh_progress_lock:
            progress = self._refresh_progress.get(progress_id)
            return dict(progress) if progress else None

    def clean_refresh_progress(self, progress_id: str) -> None:
        """清理过期进度记录。"""
        with self._refresh_progress_lock:
            self._refresh_progress.pop(progress_id, None)

    # ---- 重新登录进度追踪 ----

    def init_relogin_progress(self, progress_id: str, total: int) -> None:
        """初始化重新登录进度记录。"""
        with self._relogin_progress_lock:
            self._relogin_progress[progress_id] = {
                "total": total,
                "processed": 0,
                "done": False,
                "error": None,
                "results": [],
            }

    def update_relogin_progress(self, progress_id: str, token: str, status: str, error: str | None = None) -> None:
        """更新单个重新登录进度。当所有账号处理完毕时自动标记完成。"""
        with self._relogin_progress_lock:
            progress = self._relogin_progress.get(progress_id)
            if progress is None:
                return
            progress["processed"] += 1
            progress["results"].append({
                "token": anonymize_token(token),
                "status": status,
                "error": error,
            })
            if progress["processed"] >= progress["total"]:
                progress["done"] = True

    def finish_relogin_progress(self, progress_id: str, result: dict | None = None, error: str | None = None) -> None:
        """标记重新登录完成。"""
        with self._relogin_progress_lock:
            progress = self._relogin_progress.get(progress_id)
            if progress is None:
                return
            progress["done"] = True
            progress["result"] = result
            if error:
                progress["error"] = error

    def get_relogin_progress(self, progress_id: str) -> dict | None:
        """查询重新登录进度。"""
        with self._relogin_progress_lock:
            progress = self._relogin_progress.get(progress_id)
            return dict(progress) if progress else None

    def clean_relogin_progress(self, progress_id: str) -> None:
        """清理过期进度记录。"""
        with self._relogin_progress_lock:
            self._relogin_progress.pop(progress_id, None)

    def refresh_accounts(
        self,
        access_tokens: list[str],
        progress_id: str | None = None,
        defer_invalid_removal: bool = True,
    ) -> dict[str, Any]:
        access_tokens = list(dict.fromkeys(token for token in access_tokens if token))
        if not access_tokens:
            items = self.list_accounts()
            result = {"refreshed": 0, "errors": [], "items": items, "relogined": 0}
            if progress_id:
                self.finish_refresh_progress(progress_id, result)
            return result

        refreshed = 0
        errors = []
        max_workers = min(10, len(access_tokens))

        if progress_id:
            self.init_refresh_progress(progress_id, len(access_tokens))

        executor = ThreadPoolExecutor(max_workers=max_workers)
        try:
            futures = {
                executor.submit(self.fetch_remote_info, token, "refresh_accounts", defer_invalid_removal): token
                for token in access_tokens
            }
            for future in as_completed(futures):
                token = futures[future]
                try:
                    account = future.result()
                except (KeyboardInterrupt, SystemExit):
                    executor.shutdown(wait=False, cancel_futures=True)
                    raise
                except Exception as exc:
                    error_str = str(exc)
                    # TLS/代理连接错误是网络问题，不计入账号失败
                    from services.protocol.conversation import is_tls_connection_error
                    if not is_tls_connection_error(error_str):
                        errors.append({"token": anonymize_token(token), "error": error_str})
                else:
                    if account is not None:
                        refreshed += 1

                if progress_id:
                    self.update_refresh_progress(progress_id, token)
        except (KeyboardInterrupt, SystemExit):
            if progress_id:
                self.finish_refresh_progress(progress_id, error="cancelled")
            executor.shutdown(wait=False, cancel_futures=True)
            raise
        else:
            executor.shutdown(wait=True, cancel_futures=True)

        # 自动重新登录异常账号（仅当配置开启时）
        relogined = 0
        if config.auto_relogin_after_refresh:
            for token in access_tokens:
                account = self.get_account(token)
                if not account:
                    continue
                status = str(account.get("status") or "").strip()
                if status != "异常":
                    continue
                email = str(account.get("email") or "").strip()
                password = str(account.get("password") or "").strip()
                if not email or not password:
                    continue
                t = Thread(
                    target=self._password_re_login_thread,
                    args=(token, email, password, "auto_relogin_after_refresh"),
                    daemon=True,
                )
                t.start()
                relogined += 1

        result = {
            "refreshed": refreshed,
            "errors": errors,
            "items": self.list_accounts(),
            "relogined": relogined,
        }

        if progress_id:
            self.finish_refresh_progress(progress_id, result)

        return result

    def re_login_accounts(self, access_tokens: list[str], progress_id: str | None = None) -> dict[str, Any]:
        """对选中账号执行密码重新登录流程。

        仅对包含 email + password 的账号有效。
        登录成功后自动将状态设为"正常"。
        """
        access_tokens = list(dict.fromkeys(token for token in access_tokens if token))
        if not access_tokens:
            result = {"relogined": 0, "skipped": 0, "errors": [], "items": self.list_accounts()}
            if progress_id:
                self.finish_relogin_progress(progress_id, result)
            return result

        if progress_id:
            self.init_relogin_progress(progress_id, len(access_tokens))

        relogined = 0
        skipped = 0
        errors = []

        for token in access_tokens:
            account = self.get_account(token)
            if not account:
                errors.append({"token": anonymize_token(token), "error": "账号不存在"})
                if progress_id:
                    self.update_relogin_progress(progress_id, token, "跳过", "账号不存在")
                continue

            email = str(account.get("email") or "").strip()
            password = str(account.get("password") or "").strip()
            if not email or not password:
                skipped += 1
                if progress_id:
                    self.update_relogin_progress(progress_id, token, "跳过", "无邮箱密码")
                continue

            # 在新线程中执行密码重新登录
            t = Thread(
                target=self._password_re_login_thread,
                args=(token, email, password, "manual_relogin", progress_id),
                daemon=True,
            )
            t.start()
            relogined += 1

        result = {
            "relogined": relogined,
            "skipped": skipped,
            "errors": errors,
            "items": self.list_accounts(),
        }
        if progress_id:
            # 如果所有账号都已同步处理完毕（没有启动线程），直接标记完成
            if relogined == 0:
                self.finish_relogin_progress(progress_id, result)
            else:
                # 有线程在运行，等线程结束后再完成
                pass
        return result

    def build_export_items(self, access_tokens: list[str] | None = None) -> list[dict[str, str]]:
        target_tokens = set(token for token in (access_tokens or []) if token)
        with self._lock:
            accounts = [
                dict(item)
                for item in self._accounts.values()
                if not target_tokens or str(item.get("access_token") or "") in target_tokens
            ]

        items: list[dict[str, str]] = []
        for account in accounts:
            access_token = str(account.get("access_token") or "").strip()
            refresh_token = str(account.get("refresh_token") or "").strip()
            id_token = str(account.get("id_token") or "").strip()
            if not access_token or not refresh_token or not id_token:
                continue

            access_payload = self._decode_jwt_payload(access_token)
            id_payload = self._decode_jwt_payload(id_token)
            auth_claim = access_payload.get("https://api.openai.com/auth")
            auth_claim = auth_claim if isinstance(auth_claim, dict) else {}
            profile_claim = access_payload.get("https://api.openai.com/profile")
            profile_claim = profile_claim if isinstance(profile_claim, dict) else {}

            email = (
                str(account.get("email") or "").strip()
                or str(profile_claim.get("email") or "").strip()
                or str(id_payload.get("email") or "").strip()
            )
            account_id = (
                str(account.get("account_id") or "").strip()
                or str(auth_claim.get("chatgpt_account_id") or "").strip()
                or str(account.get("user_id") or "").strip()
            )
            item = {
                "type": str(account.get("export_type") or "codex"),
                "email": email,
                "account_id": account_id,
                "access_token": access_token,
                "refresh_token": refresh_token,
                "id_token": id_token,
                "expired": self._timestamp_to_iso(access_payload.get("exp")),
                "last_refresh": self._timestamp_to_iso(access_payload.get("iat")),
            }
            password = str(account.get("password") or "").strip()
            if password:
                item["password"] = password
            items.append(item)
        return items

    def get_stats(self) -> dict:
        with self._lock:
            items = list(self._accounts.values())
        total = len(items)
        active = sum(1 for a in items if a.get("status") == "正常")
        limited = sum(1 for a in items if a.get("status") == "限流")
        abnormal = sum(1 for a in items if a.get("status") == "异常")
        disabled = sum(1 for a in items if a.get("status") == "禁用")
        total_quota = sum(max(0, int(a.get("quota") or 0)) for a in items if a.get("status") == "正常")
        total_success = sum(int(a.get("success") or 0) for a in items)
        total_fail = sum(int(a.get("fail") or 0) for a in items)
        by_type = {}
        for a in items:
            t = a.get("type", "unknown")
            by_type[t] = by_type.get(t, 0) + 1
        return {
            "total": total,
            "cumulative_total": self._cumulative_total,
            "active": active,
            "limited": limited,
            "abnormal": abnormal,
            "disabled": disabled,
            "total_quota": total_quota,
            "total_success": total_success,
            "total_fail": total_fail,
            "by_type": by_type,
        }

    def account_health(self) -> dict:
        stats = self.get_stats()
        return {
            "healthy": stats["active"] > 0,
            "status": "ok" if stats["active"] > 0 else "degraded",
            **stats,
        }


account_service = AccountService(config.get_storage_backend())

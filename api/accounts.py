from __future__ import annotations

import asyncio
import io
import os
import tempfile
import fcntl
import json
import re
import uuid
import zipfile
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Header, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response, JSONResponse
from pydantic import BaseModel, Field

from services.auth_service import auth_service

from api.support import require_admin
from services.account_service import account_service
from services.managed_proxy_service import managed_proxy_service



class UserKeyCreateRequest(BaseModel):
    name: str = ""


class UserKeyUpdateRequest(BaseModel):
    name: str | None = None
    enabled: bool | None = None
    key: str | None = None
    regenerate: bool | None = None


class AccountCreateRequest(BaseModel):
    tokens: list[str] = Field(default_factory=list)
    accounts: list[dict[str, Any]] = Field(default_factory=list)


class AccountDeleteRequest(BaseModel):
    tokens: list[str] = Field(default_factory=list)


class AccountRefreshRequest(BaseModel):
    access_tokens: list[str] = Field(default_factory=list)


class AccountExportRequest(BaseModel):
    access_tokens: list[str] = Field(default_factory=list)
    format: Literal["json", "zip"] = "json"


class AccountUpdateRequest(BaseModel):
    access_token: str = ""
    type: str | None = None
    status: str | None = None
    quota: int | None = None
    proxy: str | None = None
    password: str | None = None
    two_factor_secret: str | None = None


class GpmSyncAccountRequest(BaseModel):
    email: str
    gpm_profile_id: str = ""
    gpm_profile_name: str = ""
    fp: dict[str, str] = Field(default_factory=dict)
    browser_cookies: list[dict[str, Any]] = Field(default_factory=list)
    logged_in: bool = False
    access_token: str = ""
    last_error: str = ""
    new_password: str = ""
    error_code: str = ""
    account_locked: bool = False
    recovery_method: str = ""
    detail_message: str = ""


class GpmPrepareProxyRequest(BaseModel):
    email: str


class CredentialsUpdateRequest(BaseModel):
    raw: str | None = None
    items: list[dict[str, Any]] | None = None
    email: str | None = None
    password: str | None = None
    two_factor_secret: str | None = None


def _account_payload_token(item: dict[str, Any]) -> str:
    return str(item.get("access_token") or item.get("accessToken") or "").strip()


def _unique_tokens(tokens: list[str]) -> list[str]:
    return list(dict.fromkeys(str(token or "").strip() for token in tokens if str(token or "").strip()))


def _download_timestamp() -> str:
    return datetime.now().strftime("%Y%m%d-%H%M%S")


def _safe_export_name(value: str, fallback: str) -> str:
    clean = re.sub(r"[^A-Za-z0-9._-]+", "-", value.strip()).strip("-._")
    return (clean or fallback)[:80]


def _account_zip_bytes(items: list[dict[str, str]]) -> bytes:
    buf = io.BytesIO()
    used_names: set[str] = set()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as archive:
        for index, item in enumerate(items, start=1):
            raw_name = item.get("email") or item.get("account_id") or f"account-{index:03d}"
            base_name = _safe_export_name(raw_name, f"account-{index:03d}")
            name = base_name
            suffix = 2
            while name in used_names:
                name = f"{base_name}-{suffix}"
                suffix += 1
            used_names.add(name)
            archive.writestr(
                f"{name}.json",
                json.dumps(item, ensure_ascii=False, indent=2) + "\n",
            )
    return buf.getvalue()


def validate_credentials(email: str, password: str | None, secret: str | None) -> tuple[str, str | None, str | None]:
    email = email.strip().lower()
    if not re.fullmatch(r"[^\s@|]+@[^\s@|]+\.[^\s@|]+", email):
        raise ValueError("Email không hợp lệ")
    if password is not None and not password:
        raise ValueError("Mật khẩu không được để trống")
    if secret is not None:
        secret = re.sub(r"\s+", "", secret).upper()
        if secret and not re.fullmatch(r"[A-Z2-7]{16,}={0,6}", secret):
            raise ValueError("2FA phải là khóa bí mật Base32, không phải mã 6 chữ số")
    return email, password, secret


def parse_credentials_line(line: str) -> tuple[str, str, str] | None:
    line = line.strip()
    if not line or line.startswith("#"):
        return None
    separator = next((sep for sep in ("|", "----", "\t", ":") if sep in line), None)
    parts = [part.strip() for part in line.split(separator)] if separator else []
    if len(parts) not in (2, 3):
        raise ValueError("Dùng định dạng email|pass|2fa (có thể để trống 2FA)")
    return validate_credentials(parts[0], parts[1], parts[2] if len(parts) == 3 else "")


def save_credentials_map(new_entries: dict[str, dict[str, str]], emit_log: bool = True) -> int:
    from services.config import DATA_DIR
    cred_path = DATA_DIR / "codex_credentials.json"
    validated = {}
    for email, cred in new_entries.items():
        clean_email, password, secret = validate_credentials(email, cred.get("password"), cred.get("two_factor_secret"))
        validated[clean_email] = {"password": password, "two_factor_secret": secret}
    with open(cred_path.with_suffix(".lock"), "a", encoding="utf-8") as lock:
        os.chmod(lock.name, 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            existing = json.loads(cred_path.read_text(encoding="utf-8")) if cred_path.is_file() else {}
            if not isinstance(existing, dict):
                raise ValueError("Kho thông tin xác thực không hợp lệ; chưa ghi đè dữ liệu")
        except (json.JSONDecodeError, UnicodeError) as exc:
            raise ValueError("Không đọc được kho thông tin xác thực; chưa ghi đè dữ liệu") from exc
        for email, cred in validated.items():
            current = existing.setdefault(email, {})
            for key, value in cred.items():
                if value is not None:
                    current[key] = value
            current["updated_at"] = datetime.now().isoformat()
        fd, temp_name = tempfile.mkstemp(prefix=".codex_credentials-", dir=DATA_DIR)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as temp:
                json.dump(existing, temp, ensure_ascii=False, indent=2)
                temp.flush()
                os.fsync(temp.fileno())
            os.replace(temp_name, cred_path)
        finally:
            if os.path.exists(temp_name):
                os.unlink(temp_name)
    from services.log_service import log_service
    for email, cred in validated.items():
        changed = account_service.update_account_credentials(email, cred["password"], cred["two_factor_secret"])
        if emit_log and changed:
            parts = []
            if cred.get("password") is not None:
                parts.append("mật khẩu")
            if cred.get("two_factor_secret"):
                parts.append("khóa 2FA")
            log_service.add_account_event(
                action="Cập nhật thông tin đăng nhập",
                status="success",
                status_label="Đã cập nhật",
                event_code="account_credentials_updated",
                email=email,
                message=f"Đã cập nhật {' và '.join(parts) if parts else 'thông tin đăng nhập'} cho tài khoản.",
                source="credentials_update",
            )
    return len(validated)


def export_error_credentials() -> dict[str, Any]:
    from services.config import DATA_DIR
    cred_path = DATA_DIR / "codex_credentials.json"
    with open(cred_path.with_suffix(".lock"), "a", encoding="utf-8") as lock:
        os.chmod(lock.name, 0o600)
        fcntl.flock(lock, fcntl.LOCK_SH)
        try:
            credentials = json.loads(cred_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, UnicodeError) as exc:
            raise HTTPException(status_code=503, detail={"error": "Không đọc được kho thông tin tài khoản; chưa xóa dữ liệu"}) from exc
        if not isinstance(credentials, dict) or any(not isinstance(key, str) or not isinstance(value, dict) for key, value in credentials.items()):
            raise HTTPException(status_code=503, detail={"error": "Kho thông tin tài khoản không hợp lệ; chưa xóa dữ liệu"})
        normalized = {}
        for key, value in credentials.items():
            email = key.strip().lower()
            if email in normalized:
                raise HTTPException(status_code=503, detail={"error": "Kho thông tin có email trùng; chưa xóa dữ liệu"})
            normalized[email] = value
        lines, targets = [], []
        for account in account_service.list_accounts():
            if account.get("status") != "异常":
                continue
            targets.append({"account": account, "credentials": normalized.get(str(account.get("email") or "" ).strip().lower(), {})})
            email = str(account.get("email") or "" ).strip().lower()
            cred = normalized.get(email, {})
            password, secret = cred.get("password"), cred.get("two_factor_secret")
            if any(value is not None and not isinstance(value, str) for value in (password, secret)):
                raise HTTPException(status_code=503, detail={"error": "Thông tin xác thực không hợp lệ; chưa xóa dữ liệu"})
            password, secret = password or "", secret or ""
            if not email or not password.strip() or not secret.strip():
                continue
            if any(character in value for value in (email, password, secret) for character in "|\r\n"):
                raise HTTPException(status_code=409, detail={"error": "Thông tin tài khoản chứa ký tự không phù hợp định dạng xuất; chưa xóa dữ liệu"})
            lines.append(f"{email}|{password}|{secret}")
        removed = 0
        if targets:
            tokens = [item["account"].get("access_token") for item in targets]
            if not all(isinstance(token, str) and token for token in tokens):
                raise HTTPException(status_code=503, detail={"error": "Không xác định được tài khoản cần xóa; chưa xóa dữ liệu"})
            removed = account_service.trash_error_accounts(tokens)
        return {"content": "\n".join(lines) + ("\n" if lines else ""), "exported_count": len(lines), "removed_count": removed, "trashed_count": removed, "items": account_service.list_accounts()}

def create_router() -> APIRouter:
    router = APIRouter()

    @router.get("/api/auth/users")
    async def list_user_keys(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"items": auth_service.list_keys(role="user", reveal_keys=True)}

    @router.post("/api/auth/users")
    async def create_user_key(body: UserKeyCreateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            item, raw_key = auth_service.create_key(role="user", name=body.name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        return {"item": item, "key": raw_key, "items": auth_service.list_keys(role="user", reveal_keys=True)}

    @router.post("/api/auth/users/{key_id}")
    async def update_user_key(
            key_id: str,
            body: UserKeyUpdateRequest,
            authorization: str | None = Header(default=None),
    ):
        require_admin(authorization)
        updates = {
            key: value
            for key, value in {
                "name": body.name,
                "enabled": body.enabled,
                "key": body.key,
                "regenerate": body.regenerate,
            }.items()
            if value is not None
        }
        if not updates:
            raise HTTPException(status_code=400, detail={"error": "还没有检测到改动，请修改后再保存"})
        try:
            item = auth_service.update_key(key_id, updates, role="user")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        if item is None:
            raise HTTPException(status_code=404, detail={"error": "这条用户密钥不存在，可能已经被删除"})
        return {"item": item, "items": auth_service.list_keys(role="user", reveal_keys=True)}

    @router.delete("/api/auth/users/{key_id}")
    async def delete_user_key(key_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not auth_service.delete_key(key_id, role="user"):
            raise HTTPException(status_code=404, detail={"error": "这条用户密钥不存在，可能已经被删除"})
        return {"items": auth_service.list_keys(role="user", reveal_keys=True)}

    @router.get("/api/accounts")
    async def get_accounts(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"items": account_service.list_accounts()}

    @router.get("/api/accounts/trash")
    async def get_account_trash(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        items = await run_in_threadpool(account_service.list_trash)
        return JSONResponse({"items": items}, headers={"Cache-Control": "no-store"})

    @router.post("/api/accounts/export-error-credentials")
    async def export_error_accounts(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        result = await run_in_threadpool(export_error_credentials)
        return JSONResponse(result, headers={"Cache-Control": "no-store", "Pragma": "no-cache"})
    @router.post("/api/accounts")
    async def create_accounts(body: AccountCreateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        account_payloads = [item for item in body.accounts if isinstance(item, dict)]
        payload_tokens = [_account_payload_token(item) for item in account_payloads]
        tokens = _unique_tokens([*body.tokens, *payload_tokens])
        if not tokens:
            raise HTTPException(status_code=400, detail={"error": "tokens is required"})
        if account_payloads:
            result = account_service.add_account_items(account_payloads)
            payload_token_set = set(_unique_tokens(payload_tokens))
            extra_tokens = [token for token in tokens if token not in payload_token_set]
            if extra_tokens:
                extra_result = account_service.add_accounts(extra_tokens)
                result["added"] = int(result.get("added") or 0) + int(extra_result.get("added") or 0)
                result["updated"] = int(result.get("updated") or 0) + int(extra_result.get("updated") or 0)
                result["skipped"] = int(result.get("skipped") or 0) + int(extra_result.get("skipped") or 0)
        else:
            result = account_service.add_accounts(tokens)
        refresh_result = account_service.refresh_accounts(tokens)
        managed_proxy_service.reconcile(check_live=False)
        return {
            **result,
            "refreshed": refresh_result.get("refreshed", 0),
            "errors": refresh_result.get("errors", []),
            "items": account_service.list_accounts(),
        }

    @router.delete("/api/accounts")
    async def delete_accounts(body: AccountDeleteRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        tokens = [str(token or "").strip() for token in body.tokens if str(token or "").strip()]
        if not tokens:
            raise HTTPException(status_code=400, detail={"error": "tokens is required"})
        return account_service.delete_accounts(tokens)

    @router.post("/api/accounts/refresh")
    async def refresh_accounts(body: AccountRefreshRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        access_tokens = [str(token or "").strip() for token in body.access_tokens if str(token or "").strip()]
        if not access_tokens:
            access_tokens = account_service.list_tokens()
        if not access_tokens:
            raise HTTPException(status_code=400, detail={"error": "access_tokens is required"})

        progress_id = str(uuid.uuid4())

        async def _do_refresh():
            try:
                await run_in_threadpool(account_service.refresh_accounts, access_tokens, progress_id, False)
            except Exception as e:
                account_service.finish_refresh_progress(progress_id, error=str(e))

        asyncio.create_task(_do_refresh())

        return {"progress_id": progress_id}

    @router.get("/api/accounts/refresh/progress/{progress_id}")
    async def get_refresh_progress(progress_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        progress = account_service.get_refresh_progress(progress_id)
        if progress is None:
            raise HTTPException(status_code=404, detail={"error": "progress not found"})
        return progress

    @router.post("/api/accounts/re-login")
    async def re_login_accounts(body: AccountRefreshRequest, authorization: str | None = Header(default=None)):
        """对选中账号执行密码重新登录流程（密码登录→验证码登录→刷新token）。"""
        require_admin(authorization)
        access_tokens = [str(token or "").strip() for token in body.access_tokens if str(token or "").strip()]
        if not access_tokens:
            raise HTTPException(status_code=400, detail={"error": "access_tokens is required"})

        progress_id = str(uuid.uuid4())

        async def _do_relogin():
            try:
                await run_in_threadpool(account_service.re_login_accounts, access_tokens, progress_id)
            except Exception as e:
                account_service.finish_relogin_progress(progress_id, error=str(e))

        asyncio.create_task(_do_relogin())

        return {"progress_id": progress_id}

    @router.get("/api/accounts/re-login/progress/{progress_id}")
    async def get_relogin_progress(progress_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        progress = account_service.get_relogin_progress(progress_id)
        if progress is None:
            raise HTTPException(status_code=404, detail={"error": "progress not found"})
        return progress

    @router.post("/api/accounts/export")
    async def export_accounts(body: AccountExportRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        access_tokens = _unique_tokens(body.access_tokens)
        items = account_service.build_export_items(access_tokens)
        if not items:
            raise HTTPException(
                status_code=400,
                detail={"error": "没有可导出的完整账号，需要同时有 access_token、refresh_token 和 id_token"},
            )

        timestamp = _download_timestamp()
        if body.format == "zip":
            content = _account_zip_bytes(items)
            return Response(
                content,
                media_type="application/zip",
                headers={"Content-Disposition": f'attachment; filename="codex-accounts-{timestamp}.zip"'},
            )

        payload: dict[str, str] | list[dict[str, str]] = items[0] if len(items) == 1 else items
        return Response(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            media_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="codex-accounts-{timestamp}.json"'},
        )

    @router.post("/api/accounts/update")
    async def update_account(body: AccountUpdateRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        access_token = str(body.access_token or "").strip()
        if not access_token:
            raise HTTPException(status_code=400, detail={"error": "access_token is required"})
        updates = {key: value for key, value in {"type": body.type, "status": body.status, "quota": body.quota, "proxy": body.proxy}.items() if value is not None}
        account = account_service.update_account(access_token, updates) if updates else None

        # Nếu có cập nhật mật khẩu hoặc 2FA Secret
        target_account = account or account_service.get_account(access_token)
        if target_account and (body.password is not None or body.two_factor_secret is not None):
            email = str(target_account.get("email") or "").lower().strip()
            if email:
                save_credentials_map({email: {"password": body.password, "two_factor_secret": body.two_factor_secret}})
                account = account_service.get_account(access_token)

        if account is None:
            raise HTTPException(status_code=404, detail={"error": "account not found"})
        return {"item": account, "items": account_service.list_accounts()}

    @router.post("/api/accounts/gpm-sync")
    async def sync_account_gpm_profile(body: GpmSyncAccountRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        clean_new_pw = str(body.new_password or "").strip()
        if body.logged_in and len(clean_new_pw) >= 8:
            try:
                await run_in_threadpool(save_credentials_map, {body.email: {"password": clean_new_pw}}, False)
            except ValueError:
                pass
        account = account_service.sync_gpm_profile(
            email=body.email,
            gpm_profile_id=body.gpm_profile_id,
            gpm_profile_name=body.gpm_profile_name,
            fp_updates=body.fp,
            browser_cookies=body.browser_cookies,
            logged_in=body.logged_in,
            new_access_token=body.access_token,
            last_error=body.last_error,
            new_password=clean_new_pw,
            error_code=body.error_code,
            account_locked=body.account_locked,
            recovery_method=body.recovery_method,
            detail_message=body.detail_message,
        )
        if account is None:
            raise HTTPException(status_code=404, detail={"error": "account not found"})
        return {"item": account}

    @router.post("/api/accounts/gpm-prepare-proxy")
    async def prepare_gpm_account_proxy(body: GpmPrepareProxyRequest, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            return await run_in_threadpool(managed_proxy_service.ensure_live_proxy_for_email, body.email)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        except KeyError as exc:
            raise HTTPException(status_code=404, detail={"error": "account not found"}) from exc
        except Exception as exc:
            raise HTTPException(status_code=502, detail={"error": str(exc)}) from exc

    @router.post("/api/accounts/credentials")
    @router.post("/api/accounts/update-credentials")
    async def update_account_credentials_api(body: CredentialsUpdateRequest, authorization: str | None = Header(default=None)):
        """API cập nhật email|pass|2fa vào tài khoản GPT."""
        require_admin(authorization)
        to_update: dict[str, dict[str, str]] = {}

        try:
            if body.raw:
                if len(body.raw) > 1_000_000 or len(body.raw.splitlines()) > 1000:
                    raise ValueError("Mỗi lần nhập tối đa 1000 dòng và 1 MB")
                for number, line in enumerate(body.raw.splitlines(), 1):
                    try:
                        parsed = parse_credentials_line(line)
                    except ValueError as exc:
                        raise ValueError(f"Dòng {number}: {exc}") from exc
                    if parsed:
                        email, password, secret = parsed
                        to_update[email] = {"password": password, "two_factor_secret": secret}
            if body.items:
                if len(body.items) > 1000:
                    raise ValueError("Mỗi lần nhập tối đa 1000 tài khoản")
                for number, item in enumerate(body.items, 1):
                    try:
                        email, password, secret = validate_credentials(
                            str(item.get("email") or ""),
                            str(item.get("password") or item.get("pass") or ""),
                            str(item.get("two_factor_secret") or item.get("2fa") or item.get("secret") or ""),
                        )
                    except ValueError as exc:
                        raise ValueError(f"Tài khoản {number}: {exc}") from exc
                    to_update[email] = {"password": password, "two_factor_secret": secret}
            if body.email:
                email, password, secret = validate_credentials(body.email, body.password, body.two_factor_secret)
                to_update[email] = {"password": password, "two_factor_secret": secret}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

        if not to_update:
            raise HTTPException(
                status_code=400,
                detail={"error": "Không tìm thấy dữ liệu hợp lệ. Vui lòng nhập định dạng email|pass|2fa hoặc JSON."}
            )

        try:
            updated_count = await run_in_threadpool(save_credentials_map, to_update)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc
        return {
            "ok": True,
            "message": f"Đã cập nhật thông tin xác thực cho {updated_count} tài khoản thành công.",
            "updated_count": updated_count,
            "updated_emails": list(to_update.keys()),
            "items": account_service.list_accounts(),
        }

    @router.get("/api/accounts/credentials")
    async def get_credentials_stats(authorization: str | None = Header(default=None)):
        """Xem thống kê các tài khoản đã có credentials."""
        require_admin(authorization)
        from services.config import DATA_DIR
        cred_path = DATA_DIR / "codex_credentials.json"
        creds = {}
        if cred_path.is_file():
            try:
                creds = json.loads(cred_path.read_text(encoding="utf-8"))
            except Exception:
                pass
        return {
            "total_credentials": len(creds),
            "emails": list(creds.keys()),
        }

    return router

from __future__ import annotations

from pathlib import Path
from threading import Event, Thread

from fastapi import HTTPException, Request

from services.account_service import account_service
from services.auth_service import auth_service
from services.config import config
from services.request_context import get_request_path
from services.rental_service import RentalAccessError, rental_service

BASE_DIR = Path(__file__).resolve().parents[1]
WEB_DIST_DIR = BASE_DIR / "web_dist"
WEB_DIST_EN_DIR = BASE_DIR / "web_dist_en"
SUPPORTED_WEB_LOCALES = {"vi", "en"}


def extract_bearer_token(authorization: str | None) -> str:
    scheme, _, value = str(authorization or "").partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        return ""
    return value.strip()


def _legacy_admin_identity(token: str) -> dict[str, object] | None:
    auth_key = str(config.auth_key or "").strip()
    if auth_key and token == auth_key:
        return {"id": "admin", "name": "Administrator", "role": "admin"}
    return None


def require_identity(authorization: str | None) -> dict[str, object]:
    token = extract_bearer_token(authorization)
    identity = _legacy_admin_identity(token) or auth_service.authenticate(token)
    if identity is None and token.startswith("sk-rent-"):
        if not get_request_path().startswith("/v1/"):
            raise HTTPException(status_code=403, detail={"error": "Rental keys are API-only"})
        try:
            identity = rental_service.identify(token)
        except RentalAccessError as exc:
            raise HTTPException(status_code=exc.status_code, detail={"error": str(exc), "code": exc.code}) from exc
    if identity is None:
        if token.startswith("sk-rent-"):
            raise HTTPException(status_code=401, detail={"error": "API Key không hợp lệ", "code": "invalid_key"})
        raise HTTPException(status_code=401, detail={"error": "The access key is invalid or expired. Sign in again."})
    return identity


def require_api_identity(
    authorization: str | None,
    *,
    identity: dict[str, object] | None = None,
    endpoint: str = "",
    model: str = "",
    summary: str = "API request",
    request_text: str = "",
    system_prompt: str = "",
    user_message: str = "",
    request_shape: dict[str, int] | None = None,
) -> dict[str, object]:
    verified = identity or require_identity(authorization)
    if verified.get("role") == "rental":
        try:
            rental_service.consume(str(verified["id"]), endpoint, model)
        except RentalAccessError as exc:
            raise HTTPException(status_code=exc.status_code, detail={"error": str(exc), "code": exc.code}) from exc
    return verified


def require_auth_key(authorization: str | None) -> None:
    require_identity(authorization)


def require_admin(authorization: str | None) -> dict[str, object]:
    identity = require_identity(authorization)
    if identity.get("role") != "admin":
        raise HTTPException(status_code=403, detail={"error": "Administrator access is required"})
    return identity


def resolve_image_base_url(request: Request) -> str:
    return config.base_url or f"{request.url.scheme}://{request.headers.get('host', request.url.netloc)}"


def raise_image_quota_error(exc: Exception) -> None:
    message = str(exc)
    if "no available image quota" in message.lower():
        raise HTTPException(status_code=429, detail={"error": "no available image quota"}) from exc
    raise HTTPException(status_code=502, detail={"error": message}) from exc


def sanitize_cpa_pool(pool: dict | None) -> dict | None:
    if not isinstance(pool, dict):
        return None
    return {key: value for key, value in pool.items() if key != "secret_key"}


def sanitize_cpa_pools(pools: list[dict]) -> list[dict]:
    return [sanitized for pool in pools if (sanitized := sanitize_cpa_pool(pool)) is not None]


def sanitize_sub2api_server(server: dict | None) -> dict | None:
    if not isinstance(server, dict):
        return None
    sanitized = {key: value for key, value in server.items() if key not in {"password", "api_key"}}
    sanitized["has_api_key"] = bool(str(server.get("api_key") or "").strip())
    return sanitized


def sanitize_sub2api_servers(servers: list[dict]) -> list[dict]:
    return [sanitized for server in servers if (sanitized := sanitize_sub2api_server(server)) is not None]


def start_limited_account_watcher(stop_event: Event) -> Thread:
    interval_seconds = config.refresh_account_interval_minute * 60

    def worker() -> None:
        while not stop_event.is_set():
            try:
                limited_tokens = account_service.list_limited_tokens()
                normal_tokens = account_service.list_normal_tokens()
                expiring_tokens = account_service.list_expiring_access_tokens()
                keepalive_tokens = account_service.list_refresh_token_keepalive_tokens()
                tokens = list(dict.fromkeys([*limited_tokens, *normal_tokens, *expiring_tokens]))
                expiring_token_set = set(expiring_tokens)
                keepalive_tokens = [token for token in keepalive_tokens if token not in expiring_token_set]
                if tokens:
                    print(
                        "[account-watcher] checking "
                        f"{len(limited_tokens)} limited accounts, "
                        f"{len(normal_tokens)} normal accounts, "
                        f"{len(expiring_tokens)} expiring access tokens"
                    )
                    account_service.refresh_accounts(tokens)
                if keepalive_tokens:
                    print(f"[account-watcher] keepalive {len(keepalive_tokens)} refresh tokens")
                    result = account_service.keepalive_refresh_tokens(keepalive_tokens)
                    if result.get("errors"):
                        print(f"[account-watcher] keepalive errors: {result['errors']}")
            except Exception as exc:
                print(f"[account-watcher] fail {exc}")
            stop_event.wait(interval_seconds)

    thread = Thread(target=worker, name="account-watcher", daemon=True)
    thread.start()
    return thread


def resolve_request_locale(request: Request) -> str:
    """Use a user override first, then edge country, then browser language."""
    override = str(request.cookies.get("app_locale") or "").strip().lower()
    if override in SUPPORTED_WEB_LOCALES:
        return override
    country = str(
        request.headers.get("cf-ipcountry")
        or request.headers.get("x-vercel-ip-country")
        or request.headers.get("x-country-code")
        or ""
    ).strip().upper()
    if country:
        return "vi" if country == "VN" else "en"
    accept_language = str(request.headers.get("accept-language") or "").lower()
    return "vi" if accept_language.startswith("vi") else "en"


def resolve_web_asset(requested_path: str, locale: str = "vi") -> Path | None:
    selected_dir = WEB_DIST_DIR if locale == "vi" else WEB_DIST_EN_DIR
    if not selected_dir.exists() and locale != "vi":
        selected_dir = WEB_DIST_DIR
    if not selected_dir.exists():
        return None
    clean_path = requested_path.strip("/")
    base_dir = selected_dir.resolve()
    candidates = [base_dir / "index.html"] if not clean_path else [
        base_dir / Path(clean_path),
        base_dir / clean_path / "index.html",
        base_dir / f"{clean_path}.html",
    ]
    for candidate in candidates:
        try:
            candidate.resolve().relative_to(base_dir)
        except ValueError:
            continue
        if candidate.is_file():
            return candidate
    return None

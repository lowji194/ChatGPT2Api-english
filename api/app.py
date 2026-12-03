from __future__ import annotations

from contextlib import asynccontextmanager
from threading import Event, Thread
from services.account_service import account_service

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from api import accounts, ai, image_tasks, system, rentals
from api.errors import install_exception_handlers
from api.support import resolve_request_locale, resolve_web_asset, start_limited_account_watcher
from services.config import config
from services.image_service import start_image_cleanup_scheduler
from services.managed_proxy_service import managed_proxy_service
from services.request_context import (
    bind_client_ip,
    bind_request_path,
    reset_client_ip,
    reset_request_path,
    resolve_client_ip,
)


def create_app() -> FastAPI:
    app_version = config.app_version

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        stop_event = Event()
        thread = start_limited_account_watcher(stop_event)
        cleanup_thread = start_image_cleanup_scheduler(stop_event)
        proxy_thread = managed_proxy_service.start(stop_event)
        def trash_cleanup_worker() -> None:
            while not stop_event.is_set():
                try:
                    account_service.purge_expired_trash()
                except Exception:
                    print("[account-trash] cleanup failed; will retry", flush=True)
                stop_event.wait(60)
        trash_thread = Thread(target=trash_cleanup_worker, name="account-trash-cleanup", daemon=True)
        trash_thread.start()
        config.cleanup_old_images()
        try:
            yield
        finally:
            stop_event.set()
            thread.join(timeout=1)
            cleanup_thread.join(timeout=1)
            proxy_thread.join(timeout=1)
            trash_thread.join(timeout=1)

    app = FastAPI(title="chatgpt2api", version=app_version, lifespan=lifespan)
    install_exception_handlers(app)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def capture_client_ip(request: Request, call_next):
        ip_token = bind_client_ip(resolve_client_ip(request))
        path_token = bind_request_path(request.url.path)
        try:
            return await call_next(request)
        finally:
            reset_request_path(path_token)
            reset_client_ip(ip_token)

    app.include_router(ai.create_router())
    app.include_router(accounts.create_router())
    app.include_router(rentals.create_router())
    app.include_router(image_tasks.create_router())
    app.include_router(system.create_router(app_version))

    @app.get("/api/locale", include_in_schema=False)
    async def get_web_locale(request: Request):
        return {
            "locale": resolve_request_locale(request),
            "country": str(request.headers.get("cf-ipcountry") or "").strip().upper() or None,
        }

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def serve_web(full_path: str, request: Request):
        locale = resolve_request_locale(request)
        headers = {
            "X-App-Locale": locale,
            "Vary": "CF-IPCountry, Accept-Language, Cookie",
        }
        asset = resolve_web_asset(full_path, locale)
        if asset is not None:
            return FileResponse(asset, headers=headers)
        if full_path.strip("/").startswith("_next/"):
            raise HTTPException(status_code=404, detail="Not Found")
        fallback = resolve_web_asset("", locale)
        if fallback is None:
            raise HTTPException(status_code=404, detail="Not Found")
        return FileResponse(fallback, headers=headers)

    return app

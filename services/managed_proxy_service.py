"""Fixed per-account SOCKS5 allocation backed by VPSManager rolling API."""

from __future__ import annotations

import os
import time
import json
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock, Thread
from urllib import request as urllib_request

from curl_cffi.requests import Session

from services.account_service import account_service
from services.proxy_service import normalize_proxy_url


class ManagedProxyService:
    max_accounts_per_proxy = 10
    check_interval_seconds = 6 * 60 * 60

    def __init__(self) -> None:
        self._run_lock = Lock()
        self._pool = self._load_pool()

    @staticmethod
    def _pool_file() -> Path:
        from services.config import DATA_DIR
        return DATA_DIR / "managed_socks5_pool.json"

    def _load_pool(self) -> list[str]:
        try:
            payload = json.loads(self._pool_file().read_text(encoding="utf-8"))
            return list(dict.fromkeys(
                normalize_proxy_url(item)
                for item in payload
                if self._is_socks5(str(item or ""))
            ))
        except Exception:
            return []

    def _save_pool(self) -> None:
        path = self._pool_file()
        temp = path.with_suffix(".json.tmp")
        temp.write_text(json.dumps(self._pool, ensure_ascii=False), encoding="utf-8")
        temp.chmod(0o600)
        temp.replace(path)

    @property
    def endpoint(self) -> str:
        return os.getenv(
            "VPSMANAGER_PROXY_URL",
            "http://127.0.0.1:3080/api/proxy/socks5",
        ).strip()

    @property
    def token(self) -> str:
        return os.getenv("VPSMANAGER_PROXY_TOKEN", "").strip()

    def enabled(self) -> bool:
        return bool(self.endpoint and self.token)

    @staticmethod
    def _is_socks5(proxy_url: str) -> bool:
        return normalize_proxy_url(proxy_url).lower().startswith("socks5h://")

    def _request_rolling_proxy(self) -> str:
        req = urllib_request.Request(
            self.endpoint,
            headers={"Authorization": f"Bearer {self.token}"},
            method="GET",
        )
        with urllib_request.urlopen(req, timeout=45) as response:
            if response.status != 200:
                return ""
            value = response.read(4096).decode("utf-8", errors="replace").strip()
        return normalize_proxy_url(value) if self._is_socks5(value) else ""

    @staticmethod
    def _is_live(proxy_url: str) -> bool:
        try:
            response = Session(proxy=normalize_proxy_url(proxy_url)).get(
                "https://chatgpt.com/favicon.ico",
                timeout=20,
            )
            return int(response.status_code or 0) < 500
        except Exception:
            return False

    def _discover_pool(self) -> None:
        """Read one complete rolling cycle and preserve its order."""
        discovered: list[str] = []
        seen_this_cycle: set[str] = set()
        for _ in range(256):
            candidate = self._request_rolling_proxy()
            if not candidate:
                continue
            if candidate in seen_this_cycle:
                break
            seen_this_cycle.add(candidate)
            discovered.append(candidate)
        if not discovered:
            raise RuntimeError("VPSManager không trả về proxy SOCKS5 live")
        self._pool = list(dict.fromkeys([*self._pool, *discovered]))
        self._save_pool()

    def reconcile(self, *, check_live: bool = False, rebalance_all: bool = False) -> dict[str, int]:
        if not self.enabled():
            raise RuntimeError("Thiếu VPSMANAGER_PROXY_TOKEN")
        if not self._run_lock.acquire(blocking=False):
            return {"accounts": 0, "changed": 0, "replaced": 0}

        try:
            accounts = account_service.proxy_assignment_snapshot()
            if not accounts:
                return {"accounts": 0, "changed": 0, "replaced": 0}

            if not self._pool:
                self._discover_pool()

            grouped: dict[str, list[str]] = {}
            pending: list[str] = []
            for item in accounts:
                token = item["access_token"]
                proxy = normalize_proxy_url(item.get("proxy", ""))
                if item.get("proxy_managed") and self._is_socks5(proxy):
                    grouped.setdefault(proxy, []).append(token)
                    if proxy not in self._pool:
                        self._pool.append(proxy)
                else:
                    pending.append(token)

            dead_proxies: set[str] = set()
            if check_live:
                with ThreadPoolExecutor(max_workers=8) as pool:
                    states = list(pool.map(self._is_live, self._pool))
                dead_proxies = {proxy for proxy, live in zip(self._pool, states) if not live}
                if dead_proxies:
                    self._pool = [proxy for proxy in self._pool if proxy not in dead_proxies]
                    self._discover_pool()

            if rebalance_all:
                pending = [item["access_token"] for item in accounts]
                grouped = {}

            live_proxies: set[str] = set(self._pool)
            for proxy, tokens in grouped.items():
                if proxy in dead_proxies:
                    dead_proxies.add(proxy)
                    pending.extend(tokens)
                    continue
                pending.extend(tokens[self.max_accounts_per_proxy :])
                grouped[proxy] = tokens[: self.max_accounts_per_proxy]

            if len(accounts) > len(self._pool) * self.max_accounts_per_proxy:
                self._discover_pool()
            if len(accounts) > len(self._pool) * self.max_accounts_per_proxy:
                raise RuntimeError(f"Không đủ proxy SOCKS5 để giữ giới hạn {self.max_accounts_per_proxy} tài khoản/proxy")

            counts = Counter({proxy: len(grouped.get(proxy, [])) for proxy in self._pool})
            assignments: dict[str, str] = {}

            for token in pending:
                available = [proxy for proxy in self._pool if counts[proxy] < self.max_accounts_per_proxy]
                if not available:
                    raise RuntimeError("Không còn proxy SOCKS5 trống")
                # Least-used + stable pool order creates P1..Pn, then P1..Pn again.
                selected = min(available, key=lambda proxy: counts[proxy])
                assignments[token] = selected
                counts[selected] += 1

            changed = account_service.apply_proxy_assignments(assignments)
            if check_live:
                account_service.mark_managed_proxies_checked(live_proxies)
            print(
                "[managed-proxy] reconciled "
                f"accounts={len(accounts)} changed={changed} replaced={len(dead_proxies)} "
                f"pool={len(self._pool)} used={sum(1 for count in counts.values() if count)}"
            )
            return {
                "accounts": len(accounts),
                "changed": changed,
                "replaced": len(dead_proxies),
            }
        finally:
            self._run_lock.release()

    def ensure_live_proxy_for_email(self, email: str) -> dict[str, object]:
        """Check an account's Robin proxy before GPM runs and rotate automatically if dead."""
        clean_email = str(email or "").strip().lower()
        if not clean_email:
            raise ValueError("email is required")
        account = account_service.get_account_by_email(clean_email)
        if not account:
            raise KeyError("account not found")

        token = str(account.get("access_token") or "").strip()
        current_proxy = normalize_proxy_url(str(account.get("proxy") or ""))
        if not self.enabled():
            return {
                "email": clean_email,
                "proxy": current_proxy,
                "changed": False,
                "live": bool(current_proxy and self._is_live(current_proxy)),
            }

        if self._is_socks5(current_proxy) and self._is_live(current_proxy):
            account_service.mark_managed_proxies_checked({current_proxy})
            return {
                "email": clean_email,
                "proxy": current_proxy,
                "changed": False,
                "live": True,
            }

        with self._run_lock:
            # Re-read under lock in case background reconcile already rotated it.
            latest = account_service.get_account_by_email(clean_email) or account
            latest_proxy = normalize_proxy_url(str(latest.get("proxy") or ""))
            if latest_proxy and latest_proxy != current_proxy and self._is_socks5(latest_proxy) and self._is_live(latest_proxy):
                account_service.mark_managed_proxies_checked({latest_proxy})
                return {
                    "email": clean_email,
                    "proxy": latest_proxy,
                    "changed": False,
                    "live": True,
                }

            dead_proxy = latest_proxy or current_proxy
            if dead_proxy:
                self._pool = [proxy for proxy in self._pool if proxy != dead_proxy]

            accounts = account_service.proxy_assignment_snapshot()
            counts = Counter(
                normalize_proxy_url(item.get("proxy", ""))
                for item in accounts
                if item.get("proxy_managed") and self._is_socks5(item.get("proxy", ""))
            )

            selected = ""
            for attempt_discover in (False, True):
                if attempt_discover or not self._pool:
                    self._discover_pool()
                candidates = [
                    proxy
                    for proxy in list(self._pool)
                    if proxy != dead_proxy and counts[proxy] < self.max_accounts_per_proxy
                ]
                candidates.sort(key=lambda proxy: counts[proxy])
                for candidate in candidates:
                    if self._is_live(candidate):
                        selected = candidate
                        break
                    self._pool = [proxy for proxy in self._pool if proxy != candidate]
                if selected:
                    break

            self._save_pool()
            if not selected:
                raise RuntimeError("Không tìm được proxy SOCKS5 live để thay thế")

            account_service.apply_proxy_assignments({token: selected})
            from services.log_service import log_service
            log_service.add_account_event(
                action="Đổi kết nối mạng",
                status="warning",
                status_label="Đã đổi kết nối",
                event_code="proxy_rotated",
                email=clean_email,
                message="Kết nối mạng cũ không phản hồi; hệ thống đã tự động chuyển sang kết nối dự phòng hoạt động.",
                source="proxy_rotation",
            )
            print(
                "[managed-proxy] rotated dead proxy before GPM "
                f"email={clean_email} changed=True",
                flush=True,
            )
            return {
                "email": clean_email,
                "proxy": selected,
                "changed": True,
                "live": True,
            }

    def start(self, stop_event: Event) -> Thread:
        def worker() -> None:
            try:
                # Rebuild the persisted mapping in pool order on every start so
                # accounts always follow P1..Pn, then P1..Pn again.
                self.reconcile(check_live=False, rebalance_all=True)
            except Exception as exc:
                print(f"[managed-proxy] initial assignment failed: {exc}")
            next_live_check = time.monotonic() + self.check_interval_seconds
            while not stop_event.wait(60):
                try:
                    now = time.monotonic()
                    run_live_check = now >= next_live_check
                    self.reconcile(check_live=run_live_check)
                    if run_live_check:
                        next_live_check = now + self.check_interval_seconds
                except Exception as exc:
                    print(f"[managed-proxy] scheduled check failed: {exc}")

        thread = Thread(target=worker, name="managed-proxy-checker", daemon=True)
        thread.start()
        return thread


managed_proxy_service = ManagedProxyService()

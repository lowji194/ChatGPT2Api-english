"""Time-based rental API keys with per-minute limits and usage accounting."""
from __future__ import annotations

import hashlib
import hmac
import json
from contextlib import contextmanager
import secrets
import sqlite3
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from services.config import DATA_DIR
from services.auth_service import _decrypt_key, _encrypt_key

BILLABLE_ENDPOINTS = {
    "/v1/images/generations", "/v1/images/edits", "/v1/chat/completions",
    "/v1/responses", "/v1/messages", "/v1/search",
    "/v1/ppt/generations", "/v1/psd/generations",
}


def now() -> datetime:
    return datetime.now(timezone.utc)


VN_TZ = timezone(timedelta(hours=7))


def iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="seconds")


def end_of_vn_day(value: datetime) -> datetime:
    vn = value.astimezone(VN_TZ)
    return vn.replace(hour=23, minute=59, second=59, microsecond=0).astimezone(timezone.utc)


class RentalAccessError(Exception):
    def __init__(self, code: str, message: str, status_code: int = 403):
        super().__init__(message)
        self.code = code
        self.status_code = status_code


class RentalService:
    def __init__(self, path: Path | str):
        self.path = str(path)
        self._initialize()

    @contextmanager
    def _connect(self):
        conn = sqlite3.connect(self.path, timeout=30, isolation_level=None)
        try:
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA busy_timeout=30000")
            conn.execute("PRAGMA foreign_keys=ON")
            yield conn
            conn.commit()
        except BaseException:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _initialize(self):
        with self._connect() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS rental_keys (
                    id TEXT PRIMARY KEY, name TEXT NOT NULL, customer TEXT NOT NULL DEFAULT '',
                    key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL,
                    expires_at TEXT NOT NULL, quota_limit INTEGER NOT NULL,
                    used_total INTEGER NOT NULL DEFAULT 0,
                    rpm_limit INTEGER NOT NULL DEFAULT 60,
                    allowed_models TEXT NOT NULL DEFAULT '[]',
                    notes TEXT NOT NULL DEFAULT '', price_vnd INTEGER NOT NULL DEFAULT 0,
                    last_used_at TEXT
                );
                CREATE TABLE IF NOT EXISTS rental_usage (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    key_id TEXT NOT NULL, used_at TEXT NOT NULL,
                    endpoint TEXT NOT NULL, model TEXT NOT NULL,
                    FOREIGN KEY (key_id) REFERENCES rental_keys(id) ON DELETE CASCADE
                );
                CREATE INDEX IF NOT EXISTS idx_rental_usage_rpm ON rental_usage(key_id, used_at);
            """)
            columns = {row["name"] for row in db.execute("PRAGMA table_info(rental_keys)")}
            if "key_encrypted" not in columns:
                db.execute("ALTER TABLE rental_keys ADD COLUMN key_encrypted TEXT NOT NULL DEFAULT ''")

    @staticmethod
    def _view(row):
        item = dict(row)
        item.pop("key_hash", None)
        encrypted = str(item.pop("key_encrypted", "") or "")
        item["can_reveal"] = bool(encrypted)
        item["key"] = (_decrypt_key(encrypted) or "") if encrypted else ""
        item["enabled"] = bool(item["enabled"])
        item["allowed_models"] = json.loads(item["allowed_models"])
        # Keep legacy columns for database compatibility; rental keys have no total cap.
        item["quota_limit"] = None
        item["quota_remaining"] = None
        item["unlimited"] = True
        item["status"] = ("disabled" if not item["enabled"] else
                          "expired" if item["expires_at"] <= iso(now()) else
                          "rate_limited" if item["rpm_used"] >= item["rpm_limit"] else "active")
        return item

    @staticmethod
    def _models(models):
        if models is None:
            return []
        if not isinstance(models, list) or len(models) > 100:
            raise ValueError("Danh sách model không hợp lệ")
        result = []
        for name in models:
            value = str(name).strip()
            if not value or len(value) > 128 or value in result:
                continue
            result.append(value)
        return result

    def list_keys(self):
        with self._connect() as db:
            rows = db.execute("""SELECT k.*, (SELECT count(*) FROM rental_usage u WHERE u.key_id=k.id AND u.used_at>?) AS rpm_used FROM rental_keys k ORDER BY created_at DESC""", (iso(now() - timedelta(minutes=1)),)).fetchall()
            return [self._view(row) for row in rows]

    def get(self, key_id: str):
        with self._connect() as db:
            row = db.execute("""SELECT k.*, (SELECT count(*) FROM rental_usage u WHERE u.key_id=k.id AND u.used_at>?) AS rpm_used FROM rental_keys k WHERE k.id=?""", (iso(now() - timedelta(minutes=1)), key_id)).fetchone()
            return self._view(row) if row else None

    def create(self, *, name: str, customer: str = "", duration_days: int = 30,
               rpm_limit: int = 60, allowed_models=None,
               notes: str = "", price_vnd: int = 0):
        if not name.strip():
            raise ValueError("Cần nhập tên gói hoặc khách hàng")
        if not 1 <= duration_days <= 3650:
            raise ValueError("Thời hạn không hợp lệ")
        if not 1 <= rpm_limit <= 10000 or not 0 <= price_vnd <= 1_000_000_000_000:
            raise ValueError("Giới hạn tốc độ hoặc giá không hợp lệ")
        key_id = uuid.uuid4().hex
        secret = "sk-rent-" + secrets.token_urlsafe(36)
        created = iso(now())
        expiry = iso(end_of_vn_day(now() + timedelta(days=duration_days)))
        with self._connect() as db:
            db.execute("""
                INSERT INTO rental_keys(id,name,customer,key_hash,key_prefix,created_at,expires_at,
                   quota_limit,rpm_limit,allowed_models,notes,price_vnd,key_encrypted)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (key_id, name.strip(), customer.strip(), hashlib.sha256(secret.encode()).hexdigest(),
                  secret[:16] + "…", created, expiry, 0, rpm_limit,
                  json.dumps(self._models(allowed_models)), notes.strip(), price_vnd, _encrypt_key(secret)))
        return self.get(key_id), secret

    def reveal(self, key_id: str) -> str | None:
        with self._connect() as db:
            row = db.execute("SELECT key_encrypted FROM rental_keys WHERE id=?", (key_id,)).fetchone()
            if not row:
                raise ValueError("Không tìm thấy key")
            return _decrypt_key(row["key_encrypted"]) or None

    def rotate(self, key_id: str) -> tuple[dict, str]:
        secret = "sk-rent-" + secrets.token_urlsafe(36)
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if not db.execute("SELECT 1 FROM rental_keys WHERE id=?", (key_id,)).fetchone():
                raise ValueError("Không tìm thấy key")
            db.execute(
                "UPDATE rental_keys SET key_hash=?, key_prefix=?, key_encrypted=? WHERE id=?",
                (hashlib.sha256(secret.encode()).hexdigest(), secret[:16] + "…", _encrypt_key(secret), key_id),
            )
        return self.get(key_id), secret

    def update(self, key_id: str, *, name=None, customer=None, enabled=None,
               rpm_limit=None, allowed_models=None, notes=None, price_vnd=None):
        allowed = {"name": name, "customer": customer, "enabled": enabled,
                   "rpm_limit": rpm_limit,
                   "allowed_models": allowed_models, "notes": notes, "price_vnd": price_vnd}
        changes = {}
        for field, value in allowed.items():
            if value is None:
                continue
            if field == "allowed_models":
                value = json.dumps(self._models(value))
            elif field == "enabled":
                value = int(bool(value))
            elif field in {"name", "customer", "notes"}:
                value = str(value).strip()
                if field == "name" and not value:
                    raise ValueError("Tên không được để trống")
            elif field in {"rpm_limit", "price_vnd"}:
                upper = {"rpm_limit": 10000, "price_vnd": 1_000_000_000_000}[field]
                minimum = 0 if field == "price_vnd" else 1
                if not minimum <= value <= upper:
                    raise ValueError("Giá trị giới hạn không hợp lệ")
            changes[field] = value
        if not changes:
            raise ValueError("Không có thay đổi")
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT 1 FROM rental_keys WHERE id=?", (key_id,)).fetchone()
            if not row:
                raise ValueError("Không tìm thấy key")
            db.execute("UPDATE rental_keys SET " + ",".join(f"{key}=?" for key in changes) + " WHERE id=?",
                       (*changes.values(), key_id))
        return self.get(key_id)

    def renew(self, key_id: str, *, extend_days: int = 30):
        if not 1 <= extend_days <= 3650:
            raise ValueError("Thời gian gia hạn không hợp lệ")
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT expires_at FROM rental_keys WHERE id=?", (key_id,)).fetchone()
            if not row:
                raise ValueError("Không tìm thấy key")
            origin = max(now(), datetime.fromisoformat(row["expires_at"]))
            expires_at = iso(end_of_vn_day(origin + timedelta(days=extend_days)))
            db.execute("UPDATE rental_keys SET expires_at=? WHERE id=?", (expires_at, key_id))
        return self.get(key_id)

    def delete(self, key_id: str) -> bool:
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            return db.execute("DELETE FROM rental_keys WHERE id=?", (key_id,)).rowcount > 0

    def identify(self, secret: str):
        if not secret.startswith("sk-rent-") or len(secret) > 256:
            return None
        secret_hash = hashlib.sha256(secret.encode()).hexdigest()
        with self._connect() as db:
            row = db.execute("SELECT * FROM rental_keys WHERE key_hash=?", (secret_hash,)).fetchone()
            if not row:
                return None
            if not hmac.compare_digest(row["key_hash"], secret_hash):
                return None
            self._check(row)
            return {"id": row["id"], "name": row["name"], "role": "rental"}

    @staticmethod
    def _check(row):
        if not row["enabled"]:
            raise RentalAccessError("key_disabled", "API Key đã bị tạm khóa")
        if row["expires_at"] <= iso(now()):
            raise RentalAccessError("key_expired", "API Key đã hết thời hạn")

    def consume(self, key_id: str, endpoint: str, model: str):
        if endpoint not in BILLABLE_ENDPOINTS:
            return
        timestamp = now()
        cutoff = iso(timestamp - timedelta(minutes=1))
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM rental_keys WHERE id=?", (key_id,)).fetchone()
            if not row:
                raise RentalAccessError("invalid_key", "Không tìm thấy API Key", 401)
            self._check(row)
            models = json.loads(row["allowed_models"])
            if models and model not in models:
                raise RentalAccessError("model_not_allowed", f"Model '{model}' chưa được cấp quyền")
            rpm = db.execute(
                "SELECT count(*) FROM rental_usage WHERE key_id=? AND used_at>?",
                (key_id, cutoff),
            ).fetchone()[0]
            if rpm >= row["rpm_limit"]:
                raise RentalAccessError("rate_limited", "Đã vượt giới hạn request/phút. Vui lòng thử lại sau.", 429)
            db.execute("UPDATE rental_keys SET used_total=used_total+1,last_used_at=? WHERE id=?",
                       (iso(timestamp), key_id))
            db.execute("INSERT INTO rental_usage(key_id,used_at,endpoint,model) VALUES(?,?,?,?)",
                       (key_id, iso(timestamp), endpoint, model))

    def usage(self, key_id: str, limit: int = 100):
        with self._connect() as db:
            rows = db.execute(
                "SELECT used_at, endpoint, model FROM rental_usage WHERE key_id=? ORDER BY id DESC LIMIT ?",
                (key_id, max(1, min(500, limit))),
            ).fetchall()
            return [dict(row) for row in rows]


rental_service = RentalService(DATA_DIR / "rentals.sqlite3")

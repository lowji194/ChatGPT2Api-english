from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from api.support import require_admin
from services.rental_service import rental_service


class RentalCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    customer: str = Field(default="", max_length=180)
    duration_days: int = Field(default=30, ge=1, le=3650)
    rpm_limit: int = Field(default=60, ge=1, le=10000)
    allowed_models: list[str] = Field(default_factory=list, max_length=100)
    notes: str = Field(default="", max_length=2000)
    price_vnd: int = Field(default=0, ge=0, le=1_000_000_000_000)


class RentalUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    customer: str | None = Field(default=None, max_length=180)
    enabled: bool | None = None
    rpm_limit: int | None = Field(default=None, ge=1, le=10000)
    allowed_models: list[str] | None = Field(default=None, max_length=100)
    notes: str | None = Field(default=None, max_length=2000)
    price_vnd: int | None = Field(default=None, ge=0, le=1_000_000_000_000)


class RentalRenew(BaseModel):
    extend_days: int = Field(default=30, ge=1, le=3650)


def create_router():
    router = APIRouter(prefix="/api/rentals")

    @router.get("")
    def list_rentals(authorization: str | None = Header(default=None)):
        require_admin(authorization)
        return {"items": rental_service.list_keys()}

    @router.post("")
    def create_rental(body: RentalCreate, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            item, secret = rental_service.create(**body.model_dump())
            return {"item": item, "key": secret}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.patch("/{key_id}")
    def update_rental(key_id: str, body: RentalUpdate, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            item = rental_service.update(key_id, **body.model_dump(exclude_unset=True))
            return {"item": item}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.post("/{key_id}/renew")
    def renew_rental(key_id: str, body: RentalRenew, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            return {"item": rental_service.renew(key_id, **body.model_dump())}
        except ValueError as exc:
            raise HTTPException(status_code=400, detail={"error": str(exc)}) from exc

    @router.get("/{key_id}/usage")
    def rental_usage(key_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not rental_service.get(key_id):
            raise HTTPException(status_code=404, detail={"error": "Không tìm thấy key"})
        return {"items": rental_service.usage(key_id)}

    @router.get("/{key_id}/key")
    def reveal_rental_key(key_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            secret = rental_service.reveal(key_id)
        except ValueError as exc:
            raise HTTPException(status_code=404, detail={"error": str(exc)}) from exc
        if not secret:
            raise HTTPException(
                status_code=409,
                detail={"error": "Key cũ được lưu một chiều nên không thể xem lại. Hãy tạo lại key để nhận khóa mới."},
            )
        return {"key": secret}

    @router.post("/{key_id}/rotate")
    def rotate_rental_key(key_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        try:
            item, secret = rental_service.rotate(key_id)
            return {"item": item, "key": secret}
        except ValueError as exc:
            raise HTTPException(status_code=404, detail={"error": str(exc)}) from exc

    @router.delete("/{key_id}")
    def delete_rental(key_id: str, authorization: str | None = Header(default=None)):
        require_admin(authorization)
        if not rental_service.delete(key_id):
            raise HTTPException(status_code=404, detail={"error": "Không tìm thấy key"})
        return {"ok": True}

    return router

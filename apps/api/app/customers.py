import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.identity import normalize_phone
from app.models import Conversation, Customer

MAX_TAGS = 10
TAG_LENGTH = 30


class LeadBrief(BaseModel):
    id: uuid.UUID
    status: str
    total_kzt: int | None
    created_at: datetime


class CustomerIn(BaseModel):
    note: str | None = Field(default=None, max_length=2000)
    tags: list[Annotated[str, Field(max_length=100)]] | None = Field(default=None, max_length=50)
    marketing_opt_out: bool | None = None


class CustomerPatch(CustomerIn):
    name: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=32)


def clean_tags(tags: list[str]) -> list[str]:
    seen: dict[str, str] = {}
    for tag in tags:
        text = " ".join(tag.split())[:TAG_LENGTH].strip()
        if text:
            seen.setdefault(text.casefold(), text)
    return list(seen.values())[:MAX_TAGS]


def apply_customer_patch(customer: Customer, body: CustomerIn) -> None:
    fields = body.model_fields_set
    if isinstance(body, CustomerPatch):
        if "name" in fields:
            customer.name = (body.name or "").strip() or None
        if "phone" in fields:
            raw = (body.phone or "").strip()
            if not raw:
                customer.phone = None
            else:
                try:
                    customer.phone = normalize_phone(raw)
                except ValueError as exc:
                    raise HTTPException(
                        status.HTTP_422_UNPROCESSABLE_CONTENT, "phone_invalid"
                    ) from exc
    if "note" in fields:
        customer.note = (body.note or "").strip() or None
    if body.tags is not None:
        customer.tags = clean_tags(body.tags)
    if (
        "marketing_opt_out" in fields
        and body.marketing_opt_out is not None
        and body.marketing_opt_out != customer.marketing_opt_out
    ):
        customer.marketing_opt_out = body.marketing_opt_out
        customer.marketing_opt_out_at = datetime.now(UTC) if body.marketing_opt_out else None


async def load_customer(db: AsyncSession, customer_id: uuid.UUID) -> Customer:
    non_sandbox = (
        select(Conversation.id)
        .where(Conversation.customer_id == Customer.id, Conversation.sandbox.is_(False))
        .exists()
    )
    customer = await db.scalar(select(Customer).where(Customer.id == customer_id, non_sandbox))
    if customer is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "customer_not_found")
    return customer

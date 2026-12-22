import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, field_validator

from app.tenders.calc import MARGIN_MAX
from app.tenders.requisites import compact, valid_bik, valid_bin, valid_iban

MONEY_MAX = 10**13

Money = Annotated[int, Field(ge=0, le=MONEY_MAX)]
Text300 = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
DocumentWarning = Literal["expired", "before_deadline", "soon"]


def optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    text = " ".join(value.split())
    return text or None


class CalcLineIn(BaseModel):
    product_id: uuid.UUID | None = None
    name: Text300
    unit: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=20)] = (
        "шт."
    )
    quantity: Decimal = Field(gt=0, le=10**9, decimal_places=3)
    unit_cost_kzt: Money
    spec: str | None = Field(default=None, max_length=2000)

    @field_validator("spec")
    @classmethod
    def tidy_spec(cls, value: str | None) -> str | None:
        return value.strip() or None if value is not None else None


class CalcIn(BaseModel):
    lines: list[CalcLineIn] = Field(min_length=1, max_length=100)
    delivery_kzt: Money = 0
    taxes_kzt: Money = 0
    other_kzt: Money = 0
    margin_percent: Decimal = Field(default=Decimal(0), ge=0, le=MARGIN_MAX, decimal_places=2)


class CalcLineOut(CalcLineIn):
    cost_kzt: int
    offer_kzt: int
    unit_price: Decimal


class CalcOut(BaseModel):
    lines: list[CalcLineOut]
    delivery_kzt: int
    taxes_kzt: int
    other_kzt: int
    margin_percent: Decimal
    goods_kzt: int
    cost_kzt: int
    offer_kzt: int
    profit_kzt: int
    reserve_kzt: int | None
    over_amount: bool


class TenderDocumentOut(BaseModel):
    id: uuid.UUID
    tender_id: uuid.UUID | None
    title: str
    file_name: str
    content_type: str
    size_bytes: int
    valid_until: date | None
    warning: DocumentWarning | None = None
    created_at: datetime


class TenderDocumentPatch(BaseModel):
    title: Text300 | None = None
    valid_until: date | None = None
    library: bool | None = None


class TenderProfileIn(BaseModel):
    name: Text300
    bin: str
    address: str | None = Field(default=None, max_length=500)
    bank: str | None = Field(default=None, max_length=300)
    iik: str | None = None
    bik: str | None = None
    director: str | None = Field(default=None, max_length=200)
    phone: str | None = Field(default=None, max_length=32)
    email: str | None = Field(default=None, max_length=254)

    @field_validator("bin")
    @classmethod
    def check_bin(cls, value: str) -> str:
        text = compact(value)
        if not valid_bin(text):
            raise ValueError("bin_invalid")
        return text

    @field_validator("iik")
    @classmethod
    def check_iik(cls, value: str | None) -> str | None:
        text = compact(value or "")
        if not text:
            return None
        if not valid_iban(text):
            raise ValueError("iik_invalid")
        return text

    @field_validator("bik")
    @classmethod
    def check_bik(cls, value: str | None) -> str | None:
        text = compact(value or "")
        if not text:
            return None
        if not valid_bik(text):
            raise ValueError("bik_invalid")
        return text

    @field_validator("address", "bank", "director", "phone", "email")
    @classmethod
    def tidy(cls, value: str | None) -> str | None:
        return optional_text(value)


class TenderProfileOut(TenderProfileIn):
    updated_at: datetime


class LossReason(BaseModel):
    reason: str
    count: int


class TenderSummary(BaseModel):
    days: int | None
    decided: int
    won: int
    lost: int
    win_rate: Decimal | None
    won_amount_kzt: int
    submitted: int
    preparing: int
    reasons: list[LossReason]

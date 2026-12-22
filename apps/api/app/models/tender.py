import uuid
from datetime import datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TenantMixin, TimestampMixin

TENDER_STAGES = ("new", "watching", "preparing", "submitted", "won", "lost", "skipped")
TENDER_SOURCES = ("goszakup", "manual")
TENDER_PORTALS = ("goszakup", "samruk", "mitwork", "other")


class TenderSearch(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "tender_searches"

    name: Mapped[str] = mapped_column(String(120))
    keywords: Mapped[list[str]] = mapped_column(ARRAY(String(100)))
    minus_words: Mapped[list[str]] = mapped_column(
        ARRAY(String(100)), server_default=sql_text("'{}'")
    )
    regions: Mapped[list[str]] = mapped_column(ARRAY(String(16)), server_default=sql_text("'{}'"))
    amount_min: Mapped[int | None] = mapped_column(BigInteger)
    amount_max: Mapped[int | None] = mapped_column(BigInteger)
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("true"))
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Tender(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "tenders"
    __table_args__ = (
        CheckConstraint(f"source IN {TENDER_SOURCES}", name="source"),
        CheckConstraint(f"stage IN {TENDER_STAGES}", name="stage"),
        CheckConstraint(f"portal IN {TENDER_PORTALS}", name="portal"),
        UniqueConstraint("tenant_id", "source", "external_id"),
        Index("ix_tenders_tenant_id_stage_deadline_at", "tenant_id", "stage", "deadline_at"),
    )

    source: Mapped[str] = mapped_column(String(16))
    portal: Mapped[str] = mapped_column(String(16))
    external_id: Mapped[str] = mapped_column(String(64))
    lot_number: Mapped[str | None] = mapped_column(String(64))
    announce_number: Mapped[str | None] = mapped_column(String(64))
    title: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    customer_name: Mapped[str | None] = mapped_column(String(500))
    customer_bin: Mapped[str | None] = mapped_column(String(12))
    amount_kzt: Mapped[int | None] = mapped_column(BigInteger)
    quantity: Mapped[Decimal | None] = mapped_column(Numeric(18, 3))
    kato: Mapped[list[str]] = mapped_column(ARRAY(String(16)), server_default=sql_text("'{}'"))
    place: Mapped[str | None] = mapped_column(String(300))
    method: Mapped[str | None] = mapped_column(String(300))
    portal_status: Mapped[str | None] = mapped_column(String(300))
    deadline_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    url: Mapped[str | None] = mapped_column(String(2048))
    files: Mapped[list[Any]] = mapped_column(JSONB, server_default=sql_text("'[]'::jsonb"))
    search_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("tender_searches.id", ondelete="SET NULL"), index=True
    )
    stage: Mapped[str] = mapped_column(String(16), server_default="new")
    our_price_kzt: Mapped[int | None] = mapped_column(BigInteger)
    cost_kzt: Mapped[int | None] = mapped_column(BigInteger)
    note: Mapped[str | None] = mapped_column(Text)
    checklist: Mapped[list[Any]] = mapped_column(JSONB, server_default=sql_text("'[]'::jsonb"))
    analysis: Mapped[dict[str, Any] | None] = mapped_column(JSONB)

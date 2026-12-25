import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TenantMixin, TimestampMixin

EVENT_KINDS = (
    "lead.created",
    "lead.done",
    "lead.cancelled",
    "visit.cancelled",
    "visit.moved",
    "visit.done",
    "visit.no_show",
    "product.created",
    "product.back_in_stock",
    "tender.won",
    "question.repeated",
)
CHAIN_KINDS = (
    "back_in_stock",
    "freed_slot",
    "after_purchase",
    "after_visit",
    "no_show",
    "new_product",
    "tender_won",
    "slow_lead",
    "question_repeat",
)
STEP_STATUSES = ("scheduled", "needs_owner", "done", "skipped", "failed", "dismissed")
WAIT_STATUSES = ("active", "notified", "cancelled")


class ShopEvent(IdMixin, TenantMixin, Base):
    __tablename__ = "shop_events"
    __table_args__ = (
        CheckConstraint(f"kind IN {EVENT_KINDS}", name="kind"),
        Index(
            "ix_shop_events_pending", "tenant_id", postgresql_where=sql_text("handled_at IS NULL")
        ),
        Index("ix_shop_events_tenant_id_kind_created_at", "tenant_id", "kind", "created_at"),
    )

    kind: Mapped[str] = mapped_column(String(32))
    subject_type: Mapped[str] = mapped_column(String(32))
    subject_id: Mapped[uuid.UUID] = mapped_column()
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=sql_text("'{}'::jsonb"))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=sql_text("now()")
    )
    handled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Chain(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "chains"
    __table_args__ = (
        CheckConstraint(f"kind IN {CHAIN_KINDS}", name="kind"),
        UniqueConstraint("tenant_id", "kind"),
    )

    kind: Mapped[str] = mapped_column(String(32))
    enabled: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("false"))
    settings: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=sql_text("'{}'::jsonb"))


class ChainStep(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "chain_steps"
    __table_args__ = (
        CheckConstraint(f"chain IN {CHAIN_KINDS}", name="chain"),
        CheckConstraint(f"status IN {STEP_STATUSES}", name="status"),
        UniqueConstraint("event_id", "chain", "step"),
        Index("ix_chain_steps_due", "due_at", postgresql_where=sql_text("status = 'scheduled'")),
        Index("ix_chain_steps_tenant_id_status_created_at", "tenant_id", "status", "created_at"),
    )

    chain: Mapped[str] = mapped_column(String(32))
    event_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("shop_events.id", ondelete="SET NULL")
    )
    step: Mapped[str] = mapped_column(String(64))
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("customers.id", ondelete="SET NULL"), index=True
    )
    due_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16), server_default="scheduled")
    summary: Mapped[str] = mapped_column(Text, server_default="")
    reason: Mapped[str | None] = mapped_column(String(200))
    link_type: Mapped[str | None] = mapped_column(String(16))
    link_id: Mapped[uuid.UUID | None] = mapped_column()
    message: Mapped[str | None] = mapped_column(Text)
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=sql_text("'{}'::jsonb"))
    decided_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProductWait(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "product_waits"
    __table_args__ = (
        CheckConstraint(f"status IN {WAIT_STATUSES}", name="status"),
        Index(
            "uq_product_waits_active",
            "product_id",
            "customer_id",
            unique=True,
            postgresql_where=sql_text("status = 'active'"),
        ),
    )

    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("customers.id", ondelete="CASCADE"), index=True
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("conversations.id", ondelete="SET NULL")
    )
    status: Mapped[str] = mapped_column(String(16), server_default="active")
    notified_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

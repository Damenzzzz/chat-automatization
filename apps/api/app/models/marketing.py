import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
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

CAMPAIGN_STATUSES = "('draft', 'scheduled', 'sending', 'done', 'cancelled')"
RECIPIENT_STATUSES = "('pending', 'sending', 'sent', 'failed', 'skipped')"
CAMPAIGN_LANGS = "('ru', 'kk')"
TEMPLATE_STATUSES = "('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')"
TEMPLATE_CATEGORIES = "('MARKETING', 'UTILITY')"


class MessageTemplate(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "message_templates"
    __table_args__ = (
        CheckConstraint(f"lang IN {CAMPAIGN_LANGS}", name="lang"),
        CheckConstraint(f"category IN {TEMPLATE_CATEGORIES}", name="category"),
        CheckConstraint(f"status IN {TEMPLATE_STATUSES}", name="status"),
        UniqueConstraint("channel_id", "name", "lang"),
    )

    channel_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("channels.id", ondelete="CASCADE"), index=True
    )
    title: Mapped[str] = mapped_column(String(200))
    name: Mapped[str] = mapped_column(String(512))
    lang: Mapped[str] = mapped_column(String(8), server_default="ru")
    category: Mapped[str] = mapped_column(String(16), server_default="MARKETING")
    body: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), server_default="draft")
    rejection_reason: Mapped[str | None] = mapped_column(String(200))
    meta_id: Mapped[str | None] = mapped_column(String(64))
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Campaign(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "campaigns"
    __table_args__ = (
        CheckConstraint(f"status IN {CAMPAIGN_STATUSES}", name="status"),
        CheckConstraint(f"lang IN {CAMPAIGN_LANGS}", name="lang"),
        Index("ix_campaigns_tenant_id_created_at", "tenant_id", "created_at"),
    )

    name: Mapped[str] = mapped_column(String(200))
    body: Mapped[str] = mapped_column(Text)
    lang: Mapped[str] = mapped_column(String(8), server_default="ru")
    audience_filter: Mapped[dict[str, Any]] = mapped_column(
        JSONB, server_default=sql_text("'{}'::jsonb")
    )
    status: Mapped[str] = mapped_column(String(16), server_default="draft")
    scheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )
    template_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("message_templates.id", ondelete="SET NULL")
    )


class CampaignRecipient(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "campaign_recipients"
    __table_args__ = (
        CheckConstraint(f"status IN {RECIPIENT_STATUSES}", name="status"),
        UniqueConstraint("campaign_id", "customer_id"),
        Index("ix_campaign_recipients_campaign_id_status", "campaign_id", "status"),
        Index("ix_campaign_recipients_tenant_id_customer_id", "tenant_id", "customer_id"),
    )

    campaign_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("campaigns.id", ondelete="CASCADE"), index=True
    )
    customer_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("customers.id", ondelete="CASCADE"), index=True
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("conversations.id", ondelete="SET NULL")
    )
    channel_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("channels.id", ondelete="SET NULL")
    )
    channel: Mapped[str | None] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(16), server_default="pending")
    reason: Mapped[str | None] = mapped_column(String(64))
    via: Mapped[str | None] = mapped_column(String(16))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

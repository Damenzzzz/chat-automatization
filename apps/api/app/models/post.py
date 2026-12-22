import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Index, String, Text, Uuid
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TenantMixin, TimestampMixin

POST_STATUSES = "('idea', 'draft', 'scheduled', 'publishing', 'published', 'failed', 'cancelled')"


class Post(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "posts"
    __table_args__ = (
        CheckConstraint(f"status IN {POST_STATUSES}", name="status"),
        CheckConstraint("lang IN ('ru', 'kk')", name="lang"),
        CheckConstraint("platforms <@ ARRAY['telegram', 'instagram']::varchar[]", name="platforms"),
        CheckConstraint(
            "image_source IS NULL OR image_source IN ('product', 'upload', 'card')",
            name="image_source",
        ),
        Index("ix_posts_tenant_id_scheduled_at", "tenant_id", "scheduled_at"),
        Index(
            "ix_posts_due",
            "scheduled_at",
            postgresql_where=sql_text("status IN ('scheduled', 'publishing')"),
        ),
    )

    topic: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(32), server_default="other")
    body: Mapped[str] = mapped_column(Text, server_default="")
    hashtags: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=sql_text("'{}'"))
    lang: Mapped[str] = mapped_column(String(8), server_default="ru")
    platforms: Mapped[list[str]] = mapped_column(ARRAY(String(16)), server_default=sql_text("'{}'"))
    product_ids: Mapped[list[uuid.UUID]] = mapped_column(
        ARRAY(Uuid), server_default=sql_text("'{}'")
    )
    image_source: Mapped[str | None] = mapped_column(String(16))
    image_key: Mapped[str | None] = mapped_column(String(300))
    image_url: Mapped[str | None] = mapped_column(Text)
    scheduled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16), server_default="idea")
    external_id: Mapped[str | None] = mapped_column(String(64))
    reminded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error: Mapped[str | None] = mapped_column(String(64))
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL")
    )

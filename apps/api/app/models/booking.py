import uuid
from datetime import date, datetime, time

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    Text,
    Time,
    UniqueConstraint,
)
from sqlalchemy import text as sql_text
from sqlalchemy.dialects.postgresql import ExcludeConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, IdMixin, TenantMixin, TimestampMixin

APPOINTMENT_STATUSES = ("pending", "booked", "done", "no_show", "cancelled")
ACTIVE_STATUSES = ("pending", "booked")
CREATED_BY = ("bot", "manager")


class BookingSettings(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "booking_settings"
    __table_args__ = (UniqueConstraint("tenant_id"),)

    enabled: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("false"))
    step_min: Mapped[int] = mapped_column(SmallInteger, server_default="30")
    lead_min: Mapped[int] = mapped_column(SmallInteger, server_default="60")
    horizon_days: Mapped[int] = mapped_column(SmallInteger, server_default="14")
    buffer_min: Mapped[int] = mapped_column(SmallInteger, server_default="0")
    default_duration_min: Mapped[int] = mapped_column(SmallInteger, server_default="60")
    auto_confirm: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("true"))


class Staff(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "staff"

    name: Mapped[str] = mapped_column(String(100))
    is_active: Mapped[bool] = mapped_column(Boolean, server_default=sql_text("true"))
    position: Mapped[int] = mapped_column(Integer, server_default="0")


class StaffService(IdMixin, TenantMixin, Base):
    __tablename__ = "staff_services"
    __table_args__ = (UniqueConstraint("staff_id", "product_id"),)

    staff_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("staff.id", ondelete="CASCADE"), index=True
    )
    product_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("products.id", ondelete="CASCADE"), index=True
    )


class StaffHours(IdMixin, TenantMixin, Base):
    __tablename__ = "staff_hours"
    __table_args__ = (
        CheckConstraint("weekday BETWEEN 0 AND 6", name="weekday"),
        CheckConstraint("start_time < end_time", name="range"),
    )

    staff_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("staff.id", ondelete="CASCADE"), index=True
    )
    weekday: Mapped[int] = mapped_column(SmallInteger)
    start_time: Mapped[time] = mapped_column(Time)
    end_time: Mapped[time] = mapped_column(Time)


class StaffException(IdMixin, TimestampMixin, TenantMixin, Base):
    """Отпуск или выходной (без часов) либо особые часы на эти дни."""

    __tablename__ = "staff_exceptions"
    __table_args__ = (
        CheckConstraint("day_from <= day_to", name="days"),
        CheckConstraint(
            "(start_time IS NULL AND end_time IS NULL)"
            " OR (start_time IS NOT NULL AND end_time IS NOT NULL AND start_time < end_time)",
            name="range",
        ),
    )

    staff_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("staff.id", ondelete="CASCADE"), index=True
    )
    day_from: Mapped[date] = mapped_column(Date)
    day_to: Mapped[date] = mapped_column(Date)
    start_time: Mapped[time | None] = mapped_column(Time)
    end_time: Mapped[time | None] = mapped_column(Time)
    note: Mapped[str | None] = mapped_column(String(200))


class Appointment(IdMixin, TimestampMixin, TenantMixin, Base):
    __tablename__ = "appointments"
    __table_args__ = (
        CheckConstraint(f"status IN {APPOINTMENT_STATUSES}", name="status"),
        CheckConstraint(f"created_by IN {CREATED_BY}", name="created_by"),
        CheckConstraint("starts_at < ends_at", name="range"),
        ExcludeConstraint(
            ("staff_id", "="),
            (sql_text("tstzrange(starts_at, ends_at)"), "&&"),
            name="no_overlap",
            using="gist",
            where=sql_text(f"status IN {ACTIVE_STATUSES}"),
        ),
        Index("ix_appointments_tenant_id_starts_at", "tenant_id", "starts_at"),
    )

    staff_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("staff.id", ondelete="CASCADE"), index=True
    )
    product_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("products.id", ondelete="SET NULL")
    )
    customer_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("customers.id", ondelete="SET NULL"), index=True
    )
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("conversations.id", ondelete="SET NULL"), index=True
    )
    lead_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("leads.id", ondelete="SET NULL"), index=True
    )
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(16), server_default="booked")
    created_by: Mapped[str] = mapped_column(String(16), server_default="manager")
    service_name: Mapped[str | None] = mapped_column(String(300))
    customer_name: Mapped[str | None] = mapped_column(String(200))
    customer_phone: Mapped[str | None] = mapped_column(String(32))
    note: Mapped[str | None] = mapped_column(Text)
    reminded_day_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reminded_soon_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

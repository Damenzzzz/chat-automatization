from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

from app.core.config import get_settings

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"
OLD_KINDS = "('digest', 'stock', 'followup', 'lead_reminders', 'tenders')"
NEW_KINDS = "('digest', 'stock', 'followup', 'lead_reminders', 'tenders', 'booking_reminders')"
TABLES = (
    "booking_settings",
    "staff",
    "staff_services",
    "staff_hours",
    "staff_exceptions",
    "appointments",
)

LEAD_REMINDERS = """
    SELECT a.tenant_id, a.kind::text FROM automations a
    JOIN tenants t ON t.id = a.tenant_id
    WHERE a.enabled AND t.status <> 'suspended'
    UNION
    SELECT l.tenant_id, 'lead_reminders' FROM leads l
    JOIN tenants t ON t.id = l.tenant_id
    WHERE t.status <> 'suspended'
      AND l.status IN ('new', 'in_progress')
      AND (
          l.remind_at <= now()
          OR (l.status = 'new' AND l.created_at > now() - interval '3 days')
      )
      AND NOT EXISTS (
          SELECT 1 FROM automations a
          WHERE a.tenant_id = l.tenant_id AND a.kind = 'lead_reminders'
      )
"""
# Напоминания о записи включены по умолчанию: строки в automations у магазина может не быть.
BOOKING_REMINDERS = """
    UNION
    SELECT ap.tenant_id, 'booking_reminders' FROM appointments ap
    JOIN tenants t ON t.id = ap.tenant_id
    JOIN booking_settings b ON b.tenant_id = ap.tenant_id AND b.enabled
    WHERE t.status <> 'suspended'
      AND ap.status = 'booked'
      AND ap.conversation_id IS NOT NULL
      AND ap.starts_at > now()
      AND ap.starts_at < now() + interval '25 hours'
      AND NOT EXISTS (
          SELECT 1 FROM automations a
          WHERE a.tenant_id = ap.tenant_id AND a.kind = 'booking_reminders'
      )
"""


def due_function(body: str) -> str:
    return f"""
        CREATE OR REPLACE FUNCTION due_automations() RETURNS TABLE (tenant_id uuid, kind text)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            {body}
        $$
    """


def tenant_columns(table: str, *, timestamps: bool = True) -> list[sa.Column[Any] | sa.Constraint]:
    columns: list[sa.Column[Any] | sa.Constraint] = [
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f(f"pk_{table}")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f(f"fk_{table}_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
    ]
    if timestamps:
        columns += [
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                server_default=sa.func.now(),
                nullable=False,
            ),
        ]
    return columns


def staff_fk(table: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["staff_id"], ["staff.id"], name=op.f(f"fk_{table}_staff_id_staff"), ondelete="CASCADE"
    )


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
    op.add_column("products", sa.Column("duration_min", sa.Integer(), nullable=True))
    op.create_check_constraint(
        op.f("ck_products_duration_min"), "products", "duration_min BETWEEN 5 AND 1440"
    )

    op.create_table(
        "booking_settings",
        *tenant_columns("booking_settings"),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("step_min", sa.SmallInteger(), server_default="30", nullable=False),
        sa.Column("lead_min", sa.SmallInteger(), server_default="60", nullable=False),
        sa.Column("horizon_days", sa.SmallInteger(), server_default="14", nullable=False),
        sa.Column("buffer_min", sa.SmallInteger(), server_default="0", nullable=False),
        sa.Column("default_duration_min", sa.SmallInteger(), server_default="60", nullable=False),
        sa.Column("auto_confirm", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.UniqueConstraint("tenant_id", name=op.f("uq_booking_settings_tenant_id")),
    )

    op.create_table(
        "staff",
        *tenant_columns("staff"),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("position", sa.Integer(), server_default="0", nullable=False),
    )

    op.create_table(
        "staff_services",
        *tenant_columns("staff_services", timestamps=False),
        sa.Column("staff_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        staff_fk("staff_services"),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_staff_services_product_id_products"),
            ondelete="CASCADE",
        ),
        sa.UniqueConstraint(
            "staff_id", "product_id", name=op.f("uq_staff_services_staff_id_product_id")
        ),
    )
    op.create_index(op.f("ix_staff_services_staff_id"), "staff_services", ["staff_id"])
    op.create_index(op.f("ix_staff_services_product_id"), "staff_services", ["product_id"])

    op.create_table(
        "staff_hours",
        *tenant_columns("staff_hours", timestamps=False),
        sa.Column("staff_id", sa.Uuid(), nullable=False),
        sa.Column("weekday", sa.SmallInteger(), nullable=False),
        sa.Column("start_time", sa.Time(), nullable=False),
        sa.Column("end_time", sa.Time(), nullable=False),
        staff_fk("staff_hours"),
        sa.CheckConstraint("weekday BETWEEN 0 AND 6", name=op.f("ck_staff_hours_weekday")),
        sa.CheckConstraint("start_time < end_time", name=op.f("ck_staff_hours_range")),
    )
    op.create_index(op.f("ix_staff_hours_staff_id"), "staff_hours", ["staff_id"])

    op.create_table(
        "staff_exceptions",
        *tenant_columns("staff_exceptions"),
        sa.Column("staff_id", sa.Uuid(), nullable=False),
        sa.Column("day_from", sa.Date(), nullable=False),
        sa.Column("day_to", sa.Date(), nullable=False),
        sa.Column("start_time", sa.Time(), nullable=True),
        sa.Column("end_time", sa.Time(), nullable=True),
        sa.Column("note", sa.String(200), nullable=True),
        staff_fk("staff_exceptions"),
        sa.CheckConstraint("day_from <= day_to", name=op.f("ck_staff_exceptions_days")),
        sa.CheckConstraint(
            "(start_time IS NULL AND end_time IS NULL)"
            " OR (start_time IS NOT NULL AND end_time IS NOT NULL AND start_time < end_time)",
            name=op.f("ck_staff_exceptions_range"),
        ),
    )
    op.create_index(op.f("ix_staff_exceptions_staff_id"), "staff_exceptions", ["staff_id"])

    op.create_table(
        "appointments",
        *tenant_columns("appointments"),
        sa.Column("staff_id", sa.Uuid(), nullable=False),
        sa.Column("product_id", sa.Uuid(), nullable=True),
        sa.Column("customer_id", sa.Uuid(), nullable=True),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("lead_id", sa.Uuid(), nullable=True),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(16), server_default="booked", nullable=False),
        sa.Column("created_by", sa.String(16), server_default="manager", nullable=False),
        sa.Column("service_name", sa.String(300), nullable=True),
        sa.Column("customer_name", sa.String(200), nullable=True),
        sa.Column("customer_phone", sa.String(32), nullable=True),
        sa.Column("note", sa.Text(), nullable=True),
        sa.Column("reminded_day_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reminded_soon_at", sa.DateTime(timezone=True), nullable=True),
        staff_fk("appointments"),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_appointments_product_id_products"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_appointments_customer_id_customers"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_appointments_conversation_id_conversations"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["lead_id"],
            ["leads.id"],
            name=op.f("fk_appointments_lead_id_leads"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'booked', 'done', 'no_show', 'cancelled')",
            name=op.f("ck_appointments_status"),
        ),
        sa.CheckConstraint(
            "created_by IN ('bot', 'manager')", name=op.f("ck_appointments_created_by")
        ),
        sa.CheckConstraint("starts_at < ends_at", name=op.f("ck_appointments_range")),
    )
    op.execute(
        "ALTER TABLE appointments ADD CONSTRAINT no_overlap EXCLUDE USING gist"
        " (staff_id WITH =, tstzrange(starts_at, ends_at) WITH &&)"
        " WHERE (status IN ('pending', 'booked'))"
    )
    op.create_index(op.f("ix_appointments_staff_id"), "appointments", ["staff_id"])
    op.create_index(op.f("ix_appointments_conversation_id"), "appointments", ["conversation_id"])
    op.create_index(
        "ix_appointments_tenant_id_starts_at", "appointments", ["tenant_id", "starts_at"]
    )

    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    for table in TABLES:
        op.create_index(op.f(f"ix_{table}_tenant_id"), table, ["tenant_id"])
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} "
            f"USING (tenant_id = {CURRENT_TENANT}) WITH CHECK (tenant_id = {CURRENT_TENANT})"
        )
        op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON {table} TO {role}")

    for table in ("automations", "automation_runs"):
        op.drop_constraint(op.f(f"ck_{table}_kind"), table, type_="check")
        op.create_check_constraint(op.f(f"ck_{table}_kind"), table, f"kind IN {NEW_KINDS}")
    op.execute(due_function(LEAD_REMINDERS + BOOKING_REMINDERS))


def downgrade() -> None:
    op.execute(due_function(LEAD_REMINDERS))
    op.execute("DELETE FROM automation_runs WHERE kind = 'booking_reminders'")
    op.execute("DELETE FROM automations WHERE kind = 'booking_reminders'")
    for table in ("automations", "automation_runs"):
        op.drop_constraint(op.f(f"ck_{table}_kind"), table, type_="check")
        op.create_check_constraint(op.f(f"ck_{table}_kind"), table, f"kind IN {OLD_KINDS}")
    for table in reversed(TABLES):
        op.drop_table(table)
    op.drop_constraint(op.f("ck_products_duration_min"), "products", type_="check")
    op.drop_column("products", "duration_min")

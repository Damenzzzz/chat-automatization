"""chains: shop events, chain settings, chain steps and product waits

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-25
"""

from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from app.core.config import get_settings

revision: str = "0035"
down_revision: str | None = "0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"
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
EMPTY_JSON = sa.text("'{}'::jsonb")
TABLES = ("shop_events", "chains", "chain_steps", "product_waits")
GRANTS = {
    "shop_events": "SELECT, INSERT, UPDATE",
    "chains": "SELECT, INSERT, UPDATE, DELETE",
    "chain_steps": "SELECT, INSERT, UPDATE",
    "product_waits": "SELECT, INSERT, UPDATE, DELETE",
}

FUNCTIONS = {
    "due_chains()": """
        CREATE FUNCTION due_chains() RETURNS TABLE (tenant_id uuid)
        LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
            SELECT x.tenant_id FROM (
                SELECT e.tenant_id FROM shop_events e WHERE e.handled_at IS NULL
                UNION
                SELECT s.tenant_id FROM chain_steps s
                WHERE s.status = 'scheduled' AND s.due_at <= now()
            ) x
            JOIN tenants t ON t.id = x.tenant_id
            WHERE t.status <> 'suspended'
        $$
    """,
    "purge_shop_events(integer)": """
        CREATE FUNCTION purge_shop_events(keep_days integer) RETURNS integer
        LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
            WITH gone AS (
                DELETE FROM shop_events
                WHERE handled_at IS NOT NULL
                  AND handled_at < now() - make_interval(days => keep_days)
                RETURNING 1
            )
            SELECT count(*)::integer FROM gone
        $$
    """,
}


def base_columns(table: str, *, timestamps: bool = True) -> list[Any]:
    columns: list[Any] = [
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
        for name in ("created_at", "updated_at"):
            columns.append(
                sa.Column(
                    name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
                )
            )
    return columns


def upgrade() -> None:
    op.create_table(
        "shop_events",
        *base_columns("shop_events", timestamps=False),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("subject_type", sa.String(32), nullable=False),
        sa.Column("subject_id", sa.Uuid(), nullable=False),
        sa.Column("data", postgresql.JSONB(), server_default=EMPTY_JSON, nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("handled_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(f"kind IN {EVENT_KINDS}", name=op.f("ck_shop_events_kind")),
    )
    op.create_index(op.f("ix_shop_events_tenant_id"), "shop_events", ["tenant_id"])
    op.create_index(
        "ix_shop_events_pending",
        "shop_events",
        ["tenant_id"],
        postgresql_where=sa.text("handled_at IS NULL"),
    )
    op.create_index(
        "ix_shop_events_tenant_id_kind_created_at",
        "shop_events",
        ["tenant_id", "kind", "created_at"],
    )

    op.create_table(
        "chains",
        *base_columns("chains"),
        sa.Column("kind", sa.String(32), nullable=False),
        sa.Column("enabled", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("settings", postgresql.JSONB(), server_default=EMPTY_JSON, nullable=False),
        sa.CheckConstraint(f"kind IN {CHAIN_KINDS}", name=op.f("ck_chains_kind")),
        sa.UniqueConstraint("tenant_id", "kind", name=op.f("uq_chains_tenant_id_kind")),
    )
    op.create_index(op.f("ix_chains_tenant_id"), "chains", ["tenant_id"])

    op.create_table(
        "chain_steps",
        *base_columns("chain_steps"),
        sa.Column("chain", sa.String(32), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=True),
        sa.Column("step", sa.String(64), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=True),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.String(16), server_default="scheduled", nullable=False),
        sa.Column("summary", sa.Text(), server_default="", nullable=False),
        sa.Column("reason", sa.String(200), nullable=True),
        sa.Column("link_type", sa.String(16), nullable=True),
        sa.Column("link_id", sa.Uuid(), nullable=True),
        sa.Column("message", sa.Text(), nullable=True),
        sa.Column("details", postgresql.JSONB(), server_default=EMPTY_JSON, nullable=False),
        sa.Column("decided_by", sa.Uuid(), nullable=True),
        sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(f"chain IN {CHAIN_KINDS}", name=op.f("ck_chain_steps_chain")),
        sa.CheckConstraint(f"status IN {STEP_STATUSES}", name=op.f("ck_chain_steps_status")),
        sa.ForeignKeyConstraint(
            ["event_id"],
            ["shop_events.id"],
            name=op.f("fk_chain_steps_event_id_shop_events"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_chain_steps_customer_id_customers"),
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["decided_by"],
            ["users.id"],
            name=op.f("fk_chain_steps_decided_by_users"),
            ondelete="SET NULL",
        ),
        sa.UniqueConstraint(
            "event_id", "chain", "step", name=op.f("uq_chain_steps_event_id_chain_step")
        ),
    )
    op.create_index(op.f("ix_chain_steps_tenant_id"), "chain_steps", ["tenant_id"])
    op.create_index(op.f("ix_chain_steps_customer_id"), "chain_steps", ["customer_id"])
    op.create_index(
        "ix_chain_steps_due",
        "chain_steps",
        ["due_at"],
        postgresql_where=sa.text("status = 'scheduled'"),
    )
    op.create_index(
        "ix_chain_steps_tenant_id_status_created_at",
        "chain_steps",
        ["tenant_id", "status", "created_at"],
    )

    op.create_table(
        "product_waits",
        *base_columns("product_waits"),
        sa.Column("product_id", sa.Uuid(), nullable=False),
        sa.Column("customer_id", sa.Uuid(), nullable=False),
        sa.Column("conversation_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(16), server_default="active", nullable=False),
        sa.Column("notified_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(f"status IN {WAIT_STATUSES}", name=op.f("ck_product_waits_status")),
        sa.ForeignKeyConstraint(
            ["product_id"],
            ["products.id"],
            name=op.f("fk_product_waits_product_id_products"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["customer_id"],
            ["customers.id"],
            name=op.f("fk_product_waits_customer_id_customers"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["conversation_id"],
            ["conversations.id"],
            name=op.f("fk_product_waits_conversation_id_conversations"),
            ondelete="SET NULL",
        ),
    )
    op.create_index(op.f("ix_product_waits_tenant_id"), "product_waits", ["tenant_id"])
    op.create_index(op.f("ix_product_waits_product_id"), "product_waits", ["product_id"])
    op.create_index(op.f("ix_product_waits_customer_id"), "product_waits", ["customer_id"])
    op.create_index(
        "uq_product_waits_active",
        "product_waits",
        ["product_id", "customer_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )

    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} "
            f"USING (tenant_id = {CURRENT_TENANT}) WITH CHECK (tenant_id = {CURRENT_TENANT})"
        )
        op.execute(f"GRANT {GRANTS[table]} ON {table} TO {role}")
    for signature, body in FUNCTIONS.items():
        op.execute(body)
        op.execute(f"REVOKE ALL ON FUNCTION {signature} FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {signature} TO {role}")


def downgrade() -> None:
    for signature in FUNCTIONS:
        op.execute(f"DROP FUNCTION IF EXISTS {signature}")
    for table in reversed(TABLES):
        op.drop_table(table)

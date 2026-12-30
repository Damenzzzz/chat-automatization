from collections.abc import Sequence

from alembic import op

revision: str = "0040"
down_revision: str | None = "0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_index(op.f("ix_appointments_lead_id"), "appointments", ["lead_id"])
    op.create_index(op.f("ix_appointments_customer_id"), "appointments", ["customer_id"])
    # Баланс — сумма всего журнала: с amount_kzt в индексе таблица не читается.
    op.create_index(
        "ix_ledger_tenant_id_amount",
        "ledger",
        ["tenant_id"],
        postgresql_include=["amount_kzt"],
    )


def downgrade() -> None:
    op.drop_index("ix_ledger_tenant_id_amount", table_name="ledger")
    op.drop_index(op.f("ix_appointments_customer_id"), table_name="appointments")
    op.drop_index(op.f("ix_appointments_lead_id"), table_name="appointments")

from collections.abc import Sequence

from alembic import op

revision: str = "0037"
down_revision: str | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

OLD_KINDS = "('digest', 'stock', 'followup', 'lead_reminders', 'tenders', 'booking_reminders')"
NEW_KINDS = (
    "('digest', 'stock', 'followup', 'lead_reminders', 'tenders', 'booking_reminders',"
    " 'self_check')"
)
TABLES = ("automations", "automation_runs")


def set_kinds(kinds: str) -> None:
    for table in TABLES:
        name = op.f(f"ck_{table}_kind")
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, f"kind IN {kinds}")


def upgrade() -> None:
    set_kinds(NEW_KINDS)


def downgrade() -> None:
    op.execute("DELETE FROM automation_runs WHERE kind = 'self_check'")
    op.execute("DELETE FROM automations WHERE kind = 'self_check'")
    set_kinds(OLD_KINDS)

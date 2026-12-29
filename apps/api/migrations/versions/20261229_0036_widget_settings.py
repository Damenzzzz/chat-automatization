from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy import make_url
from sqlalchemy.dialects import postgresql

from app.core.config import get_settings

revision: str = "0036"
down_revision: str | None = "0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "channels",
        sa.Column(
            "widget", postgresql.JSONB(), server_default=sa.text("'{}'::jsonb"), nullable=False
        ),
    )
    role = f'"{make_url(get_settings().database_url).username}"'
    _replace_lookups(role, True)


def downgrade() -> None:
    role = f'"{make_url(get_settings().database_url).username}"'
    _replace_lookups(role, False)
    op.drop_column("channels", "widget")


def _replace_lookups(role: str, include_widget: bool) -> None:
    columns = "id uuid, tenant_id uuid, type text, status text, webhook_secret text, domain text, credentials_enc bytea"
    selection = "c.id, c.tenant_id, c.type::text, c.status::text, c.webhook_secret::text, c.domain::text, c.credentials_enc"
    if include_widget:
        columns += ", widget jsonb, paused boolean"
        selection += ", c.widget, c.paused"
    for name, arg, where in (
        ("channel_lookup", "uuid", "c.id = p"),
        ("channel_by_public_key", "text", "c.public_key = p"),
    ):
        op.execute(f"DROP FUNCTION {name}({arg})")
        op.execute(
            f"CREATE FUNCTION {name}(p {arg}) RETURNS TABLE ({columns}) "  # noqa: S608
            f"LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp "
            f"AS $$ SELECT {selection} FROM channels c WHERE {where} $$"
        )
        op.execute(f"REVOKE ALL ON FUNCTION {name}({arg}) FROM PUBLIC")
        op.execute(f"GRANT EXECUTE ON FUNCTION {name}({arg}) TO {role}")

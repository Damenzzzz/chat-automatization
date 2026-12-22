from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import ARRAY

from app.core.config import get_settings

revision: str = "0033"
down_revision: str | None = "0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CURRENT_TENANT = "nullif(current_setting('app.tenant_id', true), '')::uuid"

# Публикацию запускает задача в Redis. Если она потерялась, пост находит этот запрос:
# запланированный и наступивший — на отправку, зависший в publishing — на пометку «неизвестно».
DUE = """
    CREATE FUNCTION due_posts(idle_minutes integer)
    RETURNS TABLE (tenant_id uuid, post_id uuid, status varchar)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
        SELECT p.tenant_id, p.id, p.status FROM posts p
        WHERE (p.status = 'scheduled' AND p.scheduled_at <= now())
           OR (p.status = 'publishing'
               AND p.updated_at < now() - make_interval(mins => idle_minutes))
        ORDER BY p.scheduled_at
        LIMIT 500
    $$
"""


def upgrade() -> None:
    op.add_column("tenants", sa.Column("post_channel_chat_id", sa.String(64), nullable=True))
    op.add_column("tenants", sa.Column("post_channel_title", sa.String(200), nullable=True))

    op.create_table(
        "posts",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("topic", sa.String(200), nullable=False),
        sa.Column("kind", sa.String(32), server_default="other", nullable=False),
        sa.Column("body", sa.Text(), server_default="", nullable=False),
        sa.Column("hashtags", ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False),
        sa.Column("lang", sa.String(8), server_default="ru", nullable=False),
        sa.Column(
            "platforms", ARRAY(sa.String(16)), server_default=sa.text("'{}'"), nullable=False
        ),
        sa.Column("product_ids", ARRAY(sa.Uuid()), server_default=sa.text("'{}'"), nullable=False),
        sa.Column("image_source", sa.String(16), nullable=True),
        sa.Column("image_key", sa.String(300), nullable=True),
        sa.Column("image_url", sa.Text(), nullable=True),
        sa.Column("scheduled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.String(16), server_default="idea", nullable=False),
        sa.Column("external_id", sa.String(64), nullable=True),
        sa.Column("reminded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("error", sa.String(64), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_posts")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["tenants.id"],
            name=op.f("fk_posts_tenant_id_tenants"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_posts_created_by_users"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            "status IN ('idea', 'draft', 'scheduled', 'publishing', 'published', 'failed',"
            " 'cancelled')",
            name=op.f("ck_posts_status"),
        ),
        sa.CheckConstraint("lang IN ('ru', 'kk')", name=op.f("ck_posts_lang")),
        sa.CheckConstraint(
            "platforms <@ ARRAY['telegram', 'instagram']::varchar[]",
            name=op.f("ck_posts_platforms"),
        ),
        sa.CheckConstraint(
            "image_source IS NULL OR image_source IN ('product', 'upload', 'card')",
            name=op.f("ck_posts_image_source"),
        ),
    )
    op.create_index(op.f("ix_posts_tenant_id"), "posts", ["tenant_id"])
    op.create_index("ix_posts_tenant_id_scheduled_at", "posts", ["tenant_id", "scheduled_at"])
    op.create_index(
        "ix_posts_due",
        "posts",
        ["scheduled_at"],
        postgresql_where=sa.text("status IN ('scheduled', 'publishing')"),
    )

    role = sa.make_url(get_settings().database_url).username or ""
    role = '"' + role.replace('"', '""') + '"'
    op.execute("ALTER TABLE posts ENABLE ROW LEVEL SECURITY")
    op.execute(
        f"CREATE POLICY tenant_isolation ON posts "
        f"USING (tenant_id = {CURRENT_TENANT}) WITH CHECK (tenant_id = {CURRENT_TENANT})"
    )
    op.execute(f"GRANT SELECT, INSERT, UPDATE, DELETE ON posts TO {role}")
    op.execute(DUE)
    op.execute("REVOKE ALL ON FUNCTION due_posts(integer) FROM PUBLIC")
    op.execute(f"GRANT EXECUTE ON FUNCTION due_posts(integer) TO {role}")


def downgrade() -> None:
    op.execute("DROP FUNCTION due_posts(integer)")
    op.drop_table("posts")
    op.drop_column("tenants", "post_channel_title")
    op.drop_column("tenants", "post_channel_chat_id")

import uuid
from typing import ClassVar

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.prompt import money
from app.automations.base import Context, plural
from app.chains.base import Chain, Missing, Plan, empty_catalog
from app.chains.lookup import draft_post
from app.chains.steps import finish, to_owner
from app.models import ChainStep, IngestJob, Product, ShopEvent

RUNNING = ("pending", "queued", "running")


class NewProductSettings(BaseModel):
    batch: int = Field(default=5, ge=1, le=50)


def post_body(product: Product) -> str:
    text = f"Новинка в каталоге: {product.name}."
    if product.price:
        text += f" Цена — {money(product.price)}."
    return text + " Напишите нам, чтобы узнать подробности или оформить заказ."


class NewProduct(Chain[NewProductSettings]):
    kind = "new_product"
    title = "Новый товар"
    when = "В каталоге появился новый товар"
    then = (
        "Черновик поста о новинке",
        "Если импорт добавил сразу много товаров — одна задача вместо десятков черновиков",
    )
    events = frozenset({"product.created"})
    steps: ClassVar[dict[str, str]] = {"post": "Пост о новинке", "batch": "Новые товары"}
    marketing = False
    settings_model = NewProductSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await empty_catalog(session)

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: NewProductSettings
    ) -> list[Plan] | None:
        job_id = event.data.get("job_id")
        job = await ctx.session.get(IngestJob, uuid.UUID(str(job_id))) if job_id else None
        if job is not None:
            if job.status in RUNNING:
                return None
            created = int((job.stats or {}).get("created") or 0)
            if created > settings.batch:
                return await self.batch_plan(ctx, event, str(job_id), created)
        product = await ctx.session.get(Product, event.subject_id)
        if product is None:
            return []
        return [
            Plan(
                "post",
                ctx.now,
                f"Новинка «{product.name[:120]}»",
                link_type="product",
                link_id=product.id,
            )
        ]

    async def batch_plan(
        self, ctx: Context, event: ShopEvent, job_id: str, created: int
    ) -> list[Plan]:
        first = await ctx.session.scalar(
            select(ShopEvent.id)
            .where(ShopEvent.kind == "product.created", ShopEvent.data["job_id"].astext == job_id)
            .order_by(ShopEvent.created_at, ShopEvent.id)
            .limit(1)
        )
        if first != event.id:
            return []
        word = plural(created, "новый товар", "новых товара", "новых товаров")
        return [
            Plan(
                "batch",
                ctx.now,
                f"Импорт добавил {created} {word}",
                link_type="catalog",
                details={"job_id": job_id, "count": created},
            )
        ]

    async def run(self, ctx: Context, step: ChainStep, settings: NewProductSettings) -> None:
        if step.step == "batch":
            to_owner(
                step,
                ctx.now,
                summary=f"{step.summary}: выберите, о каких рассказать в постах",
            )
            return
        product = await ctx.session.get(Product, step.link_id) if step.link_id else None
        if product is None or not product.is_active:
            finish(step, "skipped", ctx.now, reason="товара больше нет в каталоге")
            return
        post = draft_post(
            ctx.session,
            ctx.tenant_id,
            f"Новинка: {product.name[:180]}",
            post_body(product),
            [product.id],
        )
        to_owner(
            step,
            ctx.now,
            summary=f"Черновик поста о новинке «{product.name[:120]}» готов",
            link=("post", post.id),
        )

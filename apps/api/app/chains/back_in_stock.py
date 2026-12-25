import uuid
from typing import ClassVar

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context
from app.chains.base import (
    Chain,
    Missing,
    Plan,
    TextSettings,
    empty_catalog,
    no_channel,
    text_field,
)
from app.chains.lookup import customer_lang
from app.chains.steps import fill, finish, localized, message_step
from app.models import ChainStep, Product, ProductWait, ShopEvent

DEFAULT_TEXT = "Здравствуйте! «{товар}» снова в наличии. Оформить для вас?"
KAZAKH_TEXT = "Сәлеметсіз бе! «{товар}» қайтадан сатылымда. Сізге рәсімдейік пе?"
PENDING = ("scheduled", "needs_owner")


class BackInStockSettings(TextSettings):
    text: str = text_field(DEFAULT_TEXT)


def wait_of(step: ChainStep) -> uuid.UUID | None:
    value = (step.details or {}).get("wait_id")
    return uuid.UUID(value) if value else None


class BackInStock(Chain[BackInStockSettings]):
    kind = "back_in_stock"
    title = "Товар снова в наличии"
    when = "Товар, которого не было, снова появился на складе"
    then = (
        "Бот пишет каждому, кто просил сообщить о поступлении",
        "Сначала текст видите вы, если не включена отправка без одобрения",
    )
    events = frozenset({"product.back_in_stock"})
    steps: ClassVar[dict[str, str]] = {"notify": "Сообщить о поступлении"}
    # Покупатель сам попросил написать: это не реклама.
    marketing = False
    settings_model = BackInStockSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await empty_catalog(session) + await no_channel(session)

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: BackInStockSettings
    ) -> list[Plan] | None:
        product = await ctx.session.get(Product, event.subject_id)
        if product is None:
            return []
        pending = set(
            await ctx.session.scalars(
                select(ChainStep.customer_id).where(
                    ChainStep.chain == self.kind,
                    ChainStep.link_id == product.id,
                    ChainStep.status.in_(PENDING),
                )
            )
        )
        waits = await ctx.session.scalars(
            select(ProductWait)
            .where(ProductWait.product_id == product.id, ProductWait.status == "active")
            .order_by(ProductWait.created_at)
        )
        return [
            Plan(
                f"notify:{wait.customer_id}",
                ctx.now,
                f"«{product.name[:120]}» снова в наличии",
                wait.customer_id,
                "product",
                product.id,
                {
                    "wait_id": str(wait.id),
                    "conversation_id": str(wait.conversation_id) if wait.conversation_id else None,
                },
            )
            for wait in waits
            if wait.customer_id not in pending
        ]

    async def run(self, ctx: Context, step: ChainStep, settings: BackInStockSettings) -> None:
        wait_id = wait_of(step)
        wait = await ctx.session.get(ProductWait, wait_id) if wait_id else None
        if wait is None or wait.status != "active":
            finish(step, "skipped", ctx.now, reason="покупатель больше не ждёт товар")
            return
        product = await ctx.session.get(Product, wait.product_id)
        if product is None or not product.is_active or product.stock == 0:
            finish(step, "skipped", ctx.now, reason="товар снова закончился")
            return
        lang = await customer_lang(ctx.session, wait.customer_id)
        template = localized(settings.text, DEFAULT_TEXT, KAZAKH_TEXT, lang)
        text = fill(template, товар=product.name)
        if await message_step(ctx, step, text, mode=settings.mode, marketing=False) == "done":
            await self.sent(ctx, step)

    async def sent(self, ctx: Context, step: ChainStep) -> None:
        wait_id = wait_of(step)
        wait = await ctx.session.get(ProductWait, wait_id) if wait_id else None
        if wait is not None and wait.status == "active":
            wait.status, wait.notified_at, wait.updated_at = "notified", ctx.now, ctx.now

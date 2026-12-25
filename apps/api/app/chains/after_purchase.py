import uuid
from datetime import timedelta
from typing import Any, ClassVar

from pydantic import Field
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.automations.base import Context
from app.catalog.normalize import name_hash, sku_norm
from app.chains.base import Chain, Missing, Plan, TextSettings, no_channel, text_field
from app.chains.lookup import add_tag, lead_customer
from app.chains.steps import finish, localized, message_step
from app.models import ChainStep, Customer, Lead, Product, ShopEvent

DEFAULT_TEXT = (
    "Здравствуйте! Спасибо за покупку. Всё ли понравилось?"
    " Будем рады короткому отзыву — он нам очень помогает."
)
KAZAKH_TEXT = (
    "Сәлеметсіз бе! Сатып алғаныңызға рахмет. Бәрі ұнады ма?"
    " Қысқа пікір қалдырсаңыз, бізге үлкен көмек болар еді."
)
TAG_PREFIX = "покупал: "


class AfterPurchaseSettings(TextSettings):
    tag: bool = True
    review_days: int = Field(default=3, ge=0, le=60)
    review_text: str = text_field(DEFAULT_TEXT)


async def lead_categories(session: AsyncSession, items: list[Any]) -> list[str]:
    codes = {sku_norm(str(i.get("sku") or "")) for i in items if isinstance(i, dict)} - {None, ""}
    names = {name_hash(str(i.get("name") or "")) for i in items if isinstance(i, dict)}
    if not codes and not names:
        return []
    rows = await session.scalars(
        select(Product.category)
        .where(
            or_(
                Product.sku_norm.in_(list(codes)),
                and_(Product.sku_norm.is_(None), Product.name_hash.in_(list(names))),
            ),
            Product.category.is_not(None),
        )
        .order_by(Product.category)
    )
    return list(dict.fromkeys(c.strip() for c in rows if c and c.strip()))


class AfterPurchase(Chain[AfterPurchaseSettings]):
    kind = "after_purchase"
    title = "После покупки"
    when = "Заявка выполнена"
    then = (
        "Покупателю ставится метка по категории товара, например «покупал: Букеты»",
        "Через несколько дней бот просит отзыв",
    )
    events = frozenset({"lead.done"})
    steps: ClassVar[dict[str, str]] = {"tag": "Метка покупателю", "review": "Просьба об отзыве"}
    settings_model = AfterPurchaseSettings

    async def missing(self, session: AsyncSession) -> list[Missing]:
        return await no_channel(session)

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: AfterPurchaseSettings
    ) -> list[Plan] | None:
        lead = await ctx.session.get(Lead, event.subject_id)
        found = await lead_customer(ctx.session, lead) if lead else None
        if lead is None or found is None:
            return []
        customer_id, conversation_id = found
        details = {"conversation_id": str(conversation_id)}
        plans = []
        if settings.tag:
            plans.append(
                Plan("tag", ctx.now, "Метка по категории покупки", customer_id, "lead", lead.id)
            )
        if settings.review_days:
            plans.append(
                Plan(
                    "review",
                    ctx.now + timedelta(days=settings.review_days),
                    f"Попросим отзыв через {settings.review_days} дн.",
                    customer_id,
                    "lead",
                    lead.id,
                    details,
                )
            )
        return plans

    async def run(self, ctx: Context, step: ChainStep, settings: AfterPurchaseSettings) -> None:
        lead = await ctx.session.get(Lead, step.link_id) if step.link_id else None
        if lead is None or lead.status != "done":
            finish(step, "skipped", ctx.now, reason="заявка больше не выполнена")
            return
        assert step.customer_id is not None  # noqa: S101
        if step.step == "tag":
            await self.tag(ctx, step, step.customer_id, lead)
            return
        lang = await ctx.session.scalar(
            select(Customer.lang).where(Customer.id == step.customer_id)
        )
        text = localized(settings.review_text, DEFAULT_TEXT, KAZAKH_TEXT, lang)
        await message_step(ctx, step, text, mode=settings.mode)

    async def tag(self, ctx: Context, step: ChainStep, customer_id: uuid.UUID, lead: Lead) -> None:
        categories = await lead_categories(ctx.session, lead.items or [])
        if not categories:
            finish(step, "skipped", ctx.now, reason="у товаров заявки нет категории")
            return
        added = []
        for category in categories:
            label = TAG_PREFIX + category
            result = await add_tag(ctx.session, customer_id, label)
            if result == "full":
                break
            if result == "added":
                added.append(label)
        if not added:
            finish(step, "skipped", ctx.now, reason="метки уже есть или их больше 20")
            return
        labels = ", ".join(f"«{label}»" for label in added)
        finish(step, "done", ctx.now, summary=f"Метка {labels}")

import re
import uuid
from typing import Literal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.guard import WORD_AMOUNT, amounts
from app.agent.prompt import money
from app.core.config import get_settings
from app.llm import LLM, Message
from app.models import BotProfile, Product, Tenant

DISCOUNT_RE = re.compile(
    r"\d+\s*%|скидк\w*|жеңілдік\w*|промокод\w*|акци[яиюей]|распродаж\w*",
    re.IGNORECASE,
)
PERCENT_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*%")
DEADLINE_RE = re.compile(
    r"только\s+сегодня|только\s+до\b|до\s+конца\s+(?:дня|недели|месяца)"
    r"|успейте\s+(?:до|за)|осталось\s+\d+\s*(?:дн|час)"
    r"|тек\s+бүгін|тек\s+[\d.]+\s*дейін",
    re.IGNORECASE,
)


class CampaignTextRejectedError(Exception):
    def __init__(self, reasons: list[str]) -> None:
        super().__init__(", ".join(reasons))
        self.reasons = reasons


def verify_campaign_text(text: str, products: list[Product], occasion: str) -> list[str]:
    cleaned = text.strip()
    if not cleaned:
        return ["empty"]
    errors: list[str] = []
    allowed_prices = {int(p.price) for p in products if p.price is not None}
    for amount in amounts(cleaned):
        if amount.foreign:
            errors.append("foreign_currency")
        elif amount.value not in allowed_prices:
            errors.append(f"unknown_price:{amount.value}")
    if WORD_AMOUNT.search(cleaned):
        errors.append("word_amount")
    if DISCOUNT_RE.search(cleaned) and not DISCOUNT_RE.search(occasion):
        errors.append("invented_discount")
    if set(PERCENT_RE.findall(cleaned)) - set(PERCENT_RE.findall(occasion)):
        errors.append("invented_percent")
    if DEADLINE_RE.search(cleaned) and not DEADLINE_RE.search(occasion):
        errors.append("invented_deadline")
    return errors


async def suggest_campaign_text(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    llm: LLM,
    *,
    occasion: str,
    product_ids: list[uuid.UUID],
    lang: Literal["ru", "kk"] = "ru",
) -> str:
    shop_name = await session.scalar(select(Tenant.name).where(Tenant.id == tenant_id)) or "Магазин"
    tone = await session.scalar(
        select(BotProfile.tone).where(BotProfile.is_active.is_(True)).limit(1)
    )
    products: list[Product] = []
    if product_ids:
        loaded = {
            p.id: p
            for p in await session.scalars(
                select(Product).where(Product.id.in_(product_ids), Product.is_active.is_(True))
            )
        }
        products = [loaded[pid] for pid in product_ids if pid in loaded]

    lang_label = "казахском языке" if lang == "kk" else "русском языке"
    lines = [
        f"Магазин: {shop_name}.",
        f"Язык сообщения: пиши на {lang_label}.",
        f"Повод: {occasion.strip()}.",
    ]
    if tone:
        lines.append(f"Стиль общения магазина: {tone}.")
    if products:
        lines.append("Выбранные товары из каталога (используй только эти названия и цены):")
        for product in products:
            price_text = money(product.price) if product.price is not None else "цена не указана"
            lines.append(f"- {product.name} — {price_text}")
    else:
        lines.append("Товары не выбраны: не указывай никаких цен.")

    system = (
        "Ты помогаешь магазину написать короткое сообщение для рассылки покупателям в мессенджер. "
        "Пиши просто и дружелюбно, 2–4 предложения. Можно начать с обращения с переменной {имя}. "
        "Никогда не придумывай цены, скидки, проценты, промокоды и сроки действия — бери названия "
        "и цены строго из переданного списка товаров. Строку про отказ от рассылки не добавляй, "
        "она подставится автоматически. Верни только текст сообщения."
    )
    settings = get_settings()
    response = await llm.generate(
        model=settings.llm_model_reply,
        messages=[Message("system", system), Message("user", "\n".join(lines))],
        thinking=settings.llm_thinking_reply or None,
    )
    text = (response.text or "").strip()
    errors = verify_campaign_text(text, products, occasion)
    if errors:
        raise CampaignTextRejectedError(errors)
    return text

from typing import Any, ClassVar

from pydantic import BaseModel

from app.agent.prompt import money
from app.automations.base import Context, web_url
from app.chains.base import Chain, Plan
from app.chains.steps import finish, to_owner
from app.models import ChainStep, ShopEvent, Tender

TITLE_CHARS = 90


class TenderWonSettings(BaseModel):
    telegram: bool = True


def short(value: str, limit: int) -> str:
    text = " ".join(value.split())
    return text if len(text) <= limit else text[: limit - 1].rstrip() + "…"


def delivery_terms(tender: Tender) -> str | None:
    items: list[Any] = (tender.analysis or {}).get("delivery") or []
    texts = [str(item.get("text")) for item in items if isinstance(item, dict) and item.get("text")]
    return "; ".join(texts[:2]) or None


class TenderWon(Chain[TenderWonSettings]):
    kind = "tender_won"
    title = "Лот выигран"
    when = "Лот в закупках переведён в «Выиграли»"
    then = (
        "Задача вам: подготовить поставку по лоту",
        "Сообщение в Telegram, если он привязан",
    )
    events = frozenset({"tender.won"})
    steps: ClassVar[dict[str, str]] = {"task": "Подготовить поставку"}
    default_enabled = True
    marketing = False
    settings_model = TenderWonSettings

    async def plan(
        self, ctx: Context, event: ShopEvent, settings: TenderWonSettings
    ) -> list[Plan] | None:
        tender = await ctx.session.get(Tender, event.subject_id)
        if tender is None:
            return []
        return [
            Plan(
                "task",
                ctx.now,
                f"Лот выигран: «{short(tender.title, TITLE_CHARS)}»",
                link_type="tender",
                link_id=tender.id,
            )
        ]

    async def run(self, ctx: Context, step: ChainStep, settings: TenderWonSettings) -> None:
        tender = await ctx.session.get(Tender, step.link_id) if step.link_id else None
        if tender is None or tender.stage != "won":
            finish(step, "skipped", ctx.now, reason="лот больше не в «Выиграли»")
            return
        parts = [f"Лот выигран: «{short(tender.title, TITLE_CHARS)}» — подготовьте поставку."]
        amount = tender.result_amount_kzt or tender.our_price_kzt
        if amount:
            parts.append(f"Сумма: {money(amount)}.")
        terms = delivery_terms(tender)
        parts.append(
            f"Сроки поставки по разбору лота: {short(terms, 200)}."
            if terms
            else "Срок поставки сверьте с договором: в карточке лота его нет."
        )
        summary = " ".join(parts)
        to_owner(step, ctx.now, summary=summary)
        if settings.telegram:
            await ctx.tell(f"{summary}\n{web_url(f'/tenders?id={tender.id}')}", "owner")

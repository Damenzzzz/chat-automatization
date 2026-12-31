import re
import uuid
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.chains.waits import waits_enabled
from app.core.config import get_settings
from app.models import BookingSettings, BotProfile, Tenant
from app.niches import find_niche

LANG_NAMES = {"ru": "русский", "kk": "казахский"}
REPLY_LANG = {
    "ru": "русском",
    "kk": "казахском",
    "mixed": "том же языке, что и покупатель (он пишет вперемешку — можно так же)",
}


@dataclass(frozen=True)
class ShopProfile:
    name: str
    niche: str | None = None
    city: str | None = None
    tone: str | None = None
    greeting: str | None = None
    rules: dict[str, Any] = field(default_factory=dict)
    languages: tuple[str, ...] = ("ru", "kk")
    version: int | None = None
    booking: bool = False
    waits: bool = False

    @property
    def service(self) -> bool:
        niche = find_niche(self.niche)
        return niche is not None and niche.service


async def load_profile(session: AsyncSession, tenant_id: uuid.UUID) -> ShopProfile:
    tenant = await session.scalar(select(Tenant).where(Tenant.id == tenant_id))
    profile = await session.scalar(
        select(BotProfile).where(BotProfile.tenant_id == tenant_id, BotProfile.is_active)
    )
    base = ShopProfile(
        name=tenant.name if tenant else "магазин",
        niche=tenant.niche if tenant else None,
        city=tenant.city if tenant else None,
        booking=bool(await session.scalar(select(BookingSettings.enabled))),
        waits=await waits_enabled(session),
    )
    if profile is None:
        return base
    return replace(
        base,
        tone=profile.tone,
        greeting=profile.greeting,
        rules=dict(profile.rules or {}),
        languages=tuple(profile.languages or ("ru", "kk")),
        version=profile.version,
    )


def money(value: int) -> str:
    return f"{value:,}".replace(",", " ") + " ₸"


def _rule_lines(rules: dict[str, Any]) -> list[str]:
    lines = []
    for key, value in rules.items():
        if key == "address_form":
            continue
        if isinstance(value, list):
            lines += [f"- {item}" for item in value]
        else:
            lines.append(f"- {value}")
    return lines


SHOP_LINES = {
    "topic": "- Говори только о магазине: товары, наличие, цены, подбор, доставка, оплата, заказ."
    " На посторонние темы вежливо откажи и предложи помочь с покупкой.",
    "facts": "- Состав, размеры и другие свойства товара называй только по характеристикам"
    " и описанию из данных. Нужного свойства там нет — скажи, что уточнишь у менеджера.",
    "stock": "- Если остаток 0 — скажи, что товара нет в наличии, и предложи похожий.",
    "missing": "- Если среди найденных товаров нет того, что просили, прямо скажи, что такого нет,"
    " и предложи найденное как альтернативу. Не выдавай другой товар за запрошенный.",
    "terms": "- Условия магазина (доставка, оплата, возврат, обмен, гарантия, сроки) называй"
    " только по правилам магазина и базе знаний. Если в них нет ответа, не додумывай и не"
    " ссылайся на законы и общие правила: скажи, что уточнишь у менеджера.",
    "more": "- Нужен другой товар или подробности — вызови search_products, get_product"
    " или search_kb.",
    "lead": "- Для заказа собери товар, имя, телефон, адрес и время доставки и вызови create_lead.",
    "total": "- Спрашивают, сколько выйдет, — посчитай итог сам: цена × количество (товар на вес"
    " или метраж — пропорционально: 700 г при цене за 1 кг) и доставка по правилам магазина, если"
    " о ней спросили. Ограничений на количество, которых нет в данных, не придумывай.",
}
SERVICE_LINES = {
    "topic": "- Говори только о компании: услуги, цены, специалисты, адрес, график, запись."
    " На посторонние темы вежливо откажи и предложи помочь с услугой.",
    "facts": "- Что входит в услугу, сколько она длится и кто её делает, называй только"
    " по описанию из данных. Нужного там нет — скажи, что уточнишь у менеджера.",
    "stock": "- Товары каталога — это услуги: про остаток и доставку не говори. Если остаток 0,"
    " услуга сейчас не оказывается — предложи похожую.",
    "missing": "- Если среди найденных услуг нет той, что просили, прямо скажи, что такой нет,"
    " и предложи найденную как альтернативу. Не выдавай другую услугу за запрошенную.",
    "terms": "- Условия компании (оплата, отмена и перенос записи, гарантия, сроки) называй"
    " только по правилам компании и базе знаний. Если в них нет ответа, не додумывай и не"
    " ссылайся на законы и общие правила: скажи, что уточнишь у менеджера.",
    "more": "- Нужна другая услуга или подробности — вызови search_products, get_product"
    " или search_kb.",
    "lead": "- Для записи собери услугу, имя, телефон и удобные день и время и вызови create_lead:"
    " время передай в delivery_time, адрес — только для выезда к клиенту. Свободных окон ты"
    " не видишь: не говори, что время свободно или запись подтверждена, — скажи, что время"
    " подтвердит менеджер.",
    "total": "- Спрашивают, сколько выйдет за несколько услуг, — сложи их цены сам.",
}
BOOKING_LEAD = (
    "- Покупатель хочет записаться или спрашивает, когда можно и есть ли время, — сразу вызови"
    " find_slots, к менеджеру с этим не отправляй. Дня он не назвал — вызови без date."
    " Предложи покупателю только время из его ответа: два-три"
    " варианта, ближайших к тому, что он просил. Когда"
    " покупатель выбрал время и оставил имя и телефон, вызови book_appointment. Отменить или"
    " перенести запись — cancel_appointment или move_appointment. Время, которого нет в ответе"
    " инструмента, не называй свободным и не обещай."
)


def system_prompt(profile: ShopProfile) -> str:
    about = ", ".join(x for x in (profile.niche, profile.city) if x)
    address = profile.rules.get("address_form", "вы")
    languages = ", ".join(LANG_NAMES.get(code, code) for code in profile.languages)
    lines = SERVICE_LINES if profile.service else SHOP_LINES
    if profile.booking:
        lines = {**lines, "lead": BOOKING_LEAD}
    place = "компании" if profile.service else "магазина"
    parts = [
        f"Ты — консультант {place} «{profile.name}»" + (f" ({about})" if about else "") + ".",
        f"Тон: {profile.tone or 'вежливый и дружелюбный, коротко и по делу'}.",
        f"Обращайся к покупателю на «{address}».",
    ]
    if profile.greeting:
        parts.append(
            f"Приветствие в начале диалога: {profile.greeting}\n"
            "Приветствие целиком — только если покупатель просто поздоровался. Если он уже спросил"
            " о деле, хватит «Здравствуйте!», и сразу ответ: вопрос из приветствия не задавай."
        )
    parts += [
        f"Языки {place}: {languages}. Отвечай на языке покупателя — он указан в блоке"
        " «Данные для ответа».",
        "",
        "Правила:",
        lines["topic"],
        "- Цены, остатки и артикулы бери только из блока «Данные для ответа» и из результатов"
        " инструментов. Никогда не придумывай цену; если её нет — скажи, что уточнишь"
        " у менеджера.",
        lines["facts"],
        "- Суммы пиши в тенге со знаком ₸, например 24 000 ₸.",
        lines["stock"],
        lines["missing"],
        lines["terms"],
        lines["more"],
        lines["total"],
        lines["lead"],
        "- Просят живого человека или ты не можешь помочь — вызови handoff. Если ответ есть"
        " в данных, ответь сам и handoff не вызывай.",
        "- Отвечай коротко, 1–4 предложения, без таблиц и markdown.",
    ]
    shop_rules = _rule_lines(profile.rules)
    if shop_rules:
        parts += ["", f"Правила {place}:", *shop_rules]
    return "\n".join(parts)


WEEKDAYS = ("понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье")


def local_time(now: datetime | None = None) -> str:
    moment = (now or datetime.now(UTC)).astimezone(ZoneInfo(get_settings().analytics_timezone))
    return f"{WEEKDAYS[moment.weekday()]}, {moment:%d.%m.%Y %H:%M}"


ASKS_PHOTO = re.compile(r"\bфот|снимок|снимк|картинк|покаж|выгляд|сурет|көрсет|қалай көрін", re.I)
PHOTO_NOTE = (
    "Покупатель просит фото. Снимок товара с пометкой «есть фото» уйдёт ему сам вслед за твоим"
    " ответом: назови этот товар полным названием и не говори, что не можешь отправить фото."
    " У товара с пометкой «фото нет» снимка нет: прямо скажи об этом, опиши товар словами"
    " и не обещай прислать фото."
)
NO_PHOTO_NOTE = (
    "Покупатель просит фото, но снимков этих товаров нет. Прямо скажи, что фото сейчас нет,"
    " опиши товар словами по данным и не обещай прислать фото."
)

CATALOG_TITLE = "Товары из каталога (цены и остатки актуальные):"


def _product_line(item: dict[str, Any], service: bool = False, photos: bool = False) -> str:
    price = money(item["price"]) if item.get("price") is not None else "цена не указана"
    stock = item.get("stock")
    if service:
        availability = "сейчас не оказывается" if stock == 0 else ""
    elif stock is None:
        availability = "наличие уточнить"
    elif stock > 0:
        availability = f"в наличии {stock} шт."
    else:
        availability = "нет в наличии"
    sku = f"{item['sku']} " if item.get("sku") else ""
    mark = " (похожий товар в наличии)" if item.get("alternative") else ""
    if item.get("weak"):
        mark += " [?]"
    shot = ("есть фото" if item.get("photo") else "фото нет") if photos else ""
    line = f"- {sku}«{item['name']}»{mark} — " + ", ".join(
        x for x in (price, availability, shot) if x
    )
    for label, key in (("Характеристики", "attributes"), ("Описание", "description")):
        if item.get(key):
            line = (line if line.endswith((".", "!", "?", "…")) else line + ".") + (
                f" {label}: {item[key]}"
            )
    return line


def context_block(
    *,
    lang: str,
    intent: str | None,
    slots: dict[str, Any] | None,
    context: list[dict[str, Any]],
    notes: list[str] | None = None,
    service: bool = False,
    photos: bool = False,
) -> str:
    def cards(items: list[dict[str, Any]]) -> list[str]:
        return [_product_line(item, service, photos) for item in items]

    lines = [
        "[Данные для ответа]",
        f"Отвечай на {REPLY_LANG.get(lang, 'русском')} языке ({lang}).",
        f"Сейчас {local_time()} по времени магазина.",
    ]
    if intent:
        lines.append(f"Намерение покупателя: {intent}.")
    known = {k: v for k, v in (slots or {}).items() if v is not None}
    if known:
        lines.append("Известно: " + "; ".join(f"{k} = {v}" for k, v in known.items()) + ".")
    products = [c for c in context if c.get("type") == "product" and not c.get("recent")]
    recent = [c for c in context if c.get("type") == "product" and c.get("recent")]
    chunks = [c for c in context if c.get("type") == "kb"]
    leads = [c for c in context if c.get("type") == "lead"]
    if products:
        title = "Услуги (цены актуальные):" if service else CATALOG_TITLE
        lines += [title, *cards(products)]
    if recent:
        lines += [
            "Услуги, о которых уже говорили в диалоге (цены актуальные):"
            if service
            else "Товары, о которых уже говорили в диалоге (цены и остатки актуальные):",
            *cards(recent),
        ]
    if chunks:
        lines.append("База знаний магазина:")
        lines += [f"- {c.get('title') or c.get('source')}: {c['text']}" for c in chunks]
    offered = [c for c in context if c.get("type") == "slot"]
    if offered:
        lines.append("Свободное время из find_slots (только его можно предлагать):")
        days: dict[tuple[str, str], list[str]] = {}
        for c in offered:
            days.setdefault((c["date"], c["staff"]), []).append(c["time"])
        lines += [f"- {day}, мастер {who}: {', '.join(at)}" for (day, who), at in days.items()]
    for item in context:
        if item.get("type") == "appointment":
            lines.append(
                f"Запись №{item['number']}: {item.get('service') or 'услуга'}, {item['date']}"
                f" {item['time']}, мастер {item['staff']}, статус {item['status']}."
            )
    for lead in leads:
        total = f", сумма {money(lead['total_kzt'])}"
        if "placed" in lead:
            lines.append(
                f"Покупатель уже оформил заявку №{lead['number']}: {lead['placed']}"
                f"{total if lead['total_kzt'] else ''}. Ещё раз её не оформляй и телефон не"
                " спрашивай, менеджер свяжется с покупателем."
            )
        else:
            lines.append(f"Заявка №{lead['number']} создана{total}.")
    if photos and (products or recent):
        lines.append(
            PHOTO_NOTE if any(c.get("photo") for c in products + recent) else NO_PHOTO_NOTE
        )
    lines += notes or []
    lines.append("[/Данные для ответа]")
    return "\n".join(lines)

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.prompt import ShopProfile, context_block, load_profile, money, system_prompt
from app.db.session import tenant_session
from tests.agent_helpers import make_conversation

PROFILE = ShopProfile(
    name="Цветы Пион",
    niche="цветы",
    city="Алматы",
    tone="Тёплый и вежливый",
    greeting="Здравствуйте! Это «Цветы Пион».",
    rules={"address_form": "ты", "delivery": "Доставка по Алматы 2 000 ₸"},
    languages=("ru", "kk"),
)


def test_system_prompt_uses_profile() -> None:
    prompt = system_prompt(PROFILE)
    assert prompt.startswith("Ты — консультант магазина «Цветы Пион» (цветы, Алматы).")
    assert "Тон: Тёплый и вежливый." in prompt
    assert "на «ты»" in prompt
    assert "Здравствуйте! Это «Цветы Пион»." in prompt
    assert "- Доставка по Алматы 2 000 ₸" in prompt
    assert "Языки магазина: русский, казахский." in prompt
    assert "посторонние темы вежливо откажи" in prompt


def test_greeting_question_is_only_for_plain_hello() -> None:
    assert "вопрос из приветствия не задавай" in system_prompt(PROFILE)
    assert "Приветствие" not in system_prompt(ShopProfile(name="Без приветствия"))


def test_system_prompt_asks_for_total_and_own_answer() -> None:
    prompt = system_prompt(PROFILE)
    assert "посчитай итог сам: цена × количество" in prompt
    assert "Ограничений на количество, которых нет в данных, не придумывай." in prompt
    assert "Если ответ есть в данных, ответь сам и handoff не вызывай." in prompt
    service = system_prompt(SALON)
    assert "сложи их цены сам" in service
    assert "доставка по правилам магазина" not in service


def test_system_prompt_is_stable() -> None:
    assert system_prompt(PROFILE) == system_prompt(PROFILE)


def test_context_block_lists_language_and_prices() -> None:
    block = context_block(
        lang="kk",
        intent="product",
        slots={"budget_max": 30000, "sku": None},
        context=[
            {"type": "product", "sku": "PN-001", "name": "Пионы", "price": 32000, "stock": 6},
            {"type": "product", "sku": None, "name": "Тюльпаны", "price": 9000, "stock": 0},
            {"type": "kb", "source": "delivery", "title": "Доставка", "text": "2 000 ₸"},
        ],
        notes=["Подсказка"],
    )
    assert "Отвечай на казахском языке (kk)." in block
    assert "- PN-001 «Пионы» — 32 000 ₸, в наличии 6 шт." in block
    assert "- «Тюльпаны» — 9 000 ₸, нет в наличии" in block
    assert "- Доставка: 2 000 ₸" in block
    assert "budget_max = 30000" in block
    assert "sku" not in block.split("Известно:")[1].split("\n")[0]
    assert "Подсказка" in block


SALON = ShopProfile(name="Айна", niche="Салон красоты и барбершоп", city="Астана")


def test_service_business_books_instead_of_delivering() -> None:
    prompt = system_prompt(SALON)
    assert prompt.startswith(
        "Ты — консультант компании «Айна» (Салон красоты и барбершоп, Астана)."
    )
    assert "время подтвердит менеджер" in " ".join(prompt.split())
    assert "адрес и время доставки" not in prompt
    assert "магазин" not in prompt
    assert "адрес и время доставки" in system_prompt(PROFILE)


def test_service_cards_do_not_mention_stock() -> None:
    items = [
        {"type": "product", "sku": None, "name": "Маникюр", "price": 8000, "stock": None},
        {"type": "product", "sku": None, "name": "Педикюр", "price": 9000, "stock": 0},
        {"type": "product", "sku": None, "name": "Укладка", "price": 7000, "recent": True},
    ]
    block = context_block(lang="ru", intent=None, slots=None, context=items, service=True)
    assert "- «Маникюр» — 8 000 ₸\n" in block
    assert "- «Педикюр» — 9 000 ₸, сейчас не оказывается" in block
    assert "Услуги, о которых уже говорили" in block
    assert "налич" not in block and "Товары" not in block


def test_money() -> None:
    assert money(1234567) == "1 234 567 ₸"


async def test_load_profile_active_version(owner_engine: AsyncEngine) -> None:
    tenant_id, _ = await make_conversation(owner_engine)
    async with owner_engine.begin() as conn:
        for version, active, tone in ((1, False, "старый"), (2, True, "новый")):
            await conn.execute(
                text(
                    "INSERT INTO bot_profiles (tenant_id, version, is_active, tone) "
                    "VALUES (:t, :v, :a, :tone)"
                ),
                {"t": tenant_id, "v": version, "a": active, "tone": tone},
            )
    async with tenant_session(tenant_id) as session:
        profile = await load_profile(session, tenant_id)
    assert profile.name == "Цветы"
    assert profile.tone == "новый"
    assert profile.version == 2


async def test_load_profile_without_bot_profile(owner_engine: AsyncEngine) -> None:
    tenant_id, _ = await make_conversation(owner_engine)
    async with tenant_session(tenant_id) as session:
        profile = await load_profile(session, tenant_id)
    assert profile.version is None
    assert "консультант магазина «Цветы»" in system_prompt(profile)

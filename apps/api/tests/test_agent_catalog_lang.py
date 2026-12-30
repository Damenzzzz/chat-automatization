import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.understand import Understanding, router_messages
from app.llm.fake import FakeLLM
from app.search.lang import catalog_lang
from tests.agent_helpers import make_agent, make_conversation
from tests.fake_ml import make_shop

RU_CATALOG = [
    {"sku": "FL-02", "name": "Букет из красных роз", "price": 27000, "stock": 4},
    {"sku": "FL-07", "name": "Тюльпаны жёлтые", "price": 9000, "stock": 10},
]
KK_CATALOG = [
    {"sku": "FL-02", "name": "Қызыл раушан гүл шоғы", "price": 27000, "stock": 4},
    {"sku": "FL-07", "name": "Сары қызғалдақтар", "price": 9000, "stock": 10},
]
ROUTER_HINT = "Каталог магазина на русском языке: search_query и kb_query пиши на нём."
REPLY_HINT = "Каталог и база знаний на русском языке"
KK_QUESTION = "Қызыл раушан гүлдері қанша тұрады?"


@pytest.mark.parametrize(
    ("names", "lang"),
    [
        (["Букет из красных роз", "Тюльпаны жёлтые"], "ru"),
        (["Қызыл раушан гүл шоғы", "Сары қызғалдақтар"], "kk"),
        ([], None),
    ],
)
def test_catalog_lang(names: list[str], lang: str | None) -> None:
    assert catalog_lang(names) == lang


def test_router_hint_only_when_asked() -> None:
    assert ROUTER_HINT in router_messages([], KK_QUESTION, search_lang="ru")[-1].text
    assert "Каталог магазина" not in router_messages([], KK_QUESTION)[-1].text
    assert "Каталог магазина" not in router_messages([], KK_QUESTION, search_lang="en")[-1].text


async def ask(engine: AsyncEngine, catalog: list[dict[str, object]], question: str) -> FakeLLM:
    tenant_id = await make_shop(engine, catalog)
    _, conversation_id = await make_conversation(engine, tenant_id)
    lang = "kk" if question == KK_QUESTION else "ru"
    asked = Understanding(lang=lang, intent="product", complexity="low", search_query="розы")
    llm = FakeLLM([asked, "Раушан гүл шоғы 27 000 ₸ тұрады."])
    agent, _ = await make_agent(llm)
    await agent.run(tenant_id=tenant_id, conversation_id=conversation_id, text=question)
    return llm


async def test_kazakh_buyer_russian_catalog_gets_search_language(owner_engine: AsyncEngine) -> None:
    llm = await ask(owner_engine, RU_CATALOG, KK_QUESTION)
    assert ROUTER_HINT in llm.calls[0].messages[-1].text
    assert REPLY_HINT in llm.calls[1].messages[-1].text


async def test_same_language_needs_no_hint(owner_engine: AsyncEngine) -> None:
    llm = await ask(owner_engine, RU_CATALOG, "Сколько стоят красные розы?")
    assert "Каталог магазина" not in llm.calls[0].messages[-1].text
    assert REPLY_HINT not in llm.calls[1].messages[-1].text

    llm = await ask(owner_engine, KK_CATALOG, KK_QUESTION)
    assert "Каталог магазина" not in llm.calls[0].messages[-1].text
    assert "Каталог и база знаний" not in llm.calls[1].messages[-1].text

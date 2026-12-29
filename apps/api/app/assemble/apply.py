from typing import Any

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.assemble.draft import ABOUT_KEY, ABOUT_PREFIX, RULE_PREFIX, Draft, RuleKey
from app.auth.deps import Principal
from app.catalog.manual import new_product
from app.catalog.normalize import clean_text, name_hash
from app.chains.events import emit
from app.models import KbChunk, Product
from app.routers.bot_profile import active_profile, new_profile_version
from app.routers.kb import MANUAL_SOURCE, TEXT_LIMIT, TITLE_LIMIT


class ApplyRule(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: RuleKey
    text: str = Field(min_length=1, max_length=1000)


class ApplyArticle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=TITLE_LIMIT)
    text: str = Field(min_length=1, max_length=TEXT_LIMIT)


class ApplyProduct(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    name: str | None = Field(default=None, max_length=300)


class ApplyIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    about: str | None = Field(default=None, max_length=1000)
    greeting: str | None = Field(default=None, max_length=2000)
    rules: list[ApplyRule] = Field(default_factory=list, max_length=4)
    articles: list[ApplyArticle] = Field(default_factory=list, max_length=40)
    products: list[ApplyProduct] = Field(default_factory=list, max_length=100)


class ApplyOut(BaseModel):
    profile_version: int | None = None
    articles_added: int = 0
    articles_skipped: int = 0
    products_added: int = 0
    products_skipped: int = 0


async def _apply_profile(session: AsyncSession, principal: Principal, body: ApplyIn) -> int | None:
    current = await active_profile(session)
    values: dict[str, Any] = {
        "tone": current.tone if current else None,
        "greeting": current.greeting if current else None,
        "rules": dict(current.rules or {}) if current else {},
        "languages": list(current.languages) if current else ["ru", "kk"],
        "model_policy": dict(current.model_policy or {}) if current else {},
    }
    rules: dict[str, Any] = dict(values["rules"])
    for rule in body.rules:
        if text := clean_text(rule.text):
            rules[rule.key] = f"{RULE_PREFIX[rule.key]}: {text}"
    if about := clean_text(body.about):
        rules[ABOUT_KEY] = f"{ABOUT_PREFIX}: {about}"
    greeting = clean_text(body.greeting)
    changed = rules != values["rules"] or bool(greeting and greeting != values["greeting"])
    if not changed:
        return None
    values["rules"] = rules
    if greeting:
        values["greeting"] = greeting
    profile = await new_profile_version(
        session, principal, values, current.version if current else None
    )
    return profile.version


async def _apply_articles(
    session: AsyncSession, principal: Principal, body: ApplyIn
) -> tuple[int, int]:
    titles = await session.scalars(
        select(func.lower(KbChunk.title)).where(KbChunk.title.is_not(None))
    )
    known = {t for t in titles if t}
    added = skipped = 0
    for article in body.articles:
        title, text = clean_text(article.title), (article.text or "").strip()
        if not title or not text or title.lower() in known:
            skipped += 1
            continue
        known.add(title.lower())
        session.add(
            KbChunk(
                tenant_id=principal.tenant_id,
                source=MANUAL_SOURCE,
                title=title,
                text=text,
                embedding_stale=True,
            )
        )
        added += 1
    return added, skipped


async def _apply_products(
    session: AsyncSession, principal: Principal, draft: Draft, body: ApplyIn
) -> tuple[int, int]:
    by_id = {p.id: p for p in draft.products}
    hashes = set(
        await session.scalars(select(Product.name_hash).where(Product.name_hash.is_not(None)))
    )
    added = skipped = 0
    for choice in body.products:
        found = by_id.get(choice.id)
        name = clean_text(choice.name) or (found.name if found else None)
        if found is None or not name or name_hash(name) in hashes:
            skipped += 1
            continue
        hashes.add(name_hash(name))
        product = new_product(
            principal.tenant_id,
            name,
            category=found.category,
            description=found.description,
            price=found.price,
        )
        try:
            async with session.begin_nested():
                session.add(product)
        except IntegrityError:
            skipped += 1
            continue
        emit(session, "product.created", product)
        added += 1
    return added, skipped


async def apply_draft(
    session: AsyncSession, principal: Principal, draft: Draft, body: ApplyIn
) -> ApplyOut:
    out = ApplyOut()
    out.profile_version = await _apply_profile(session, principal, body)
    out.articles_added, out.articles_skipped = await _apply_articles(session, principal, body)
    out.products_added, out.products_skipped = await _apply_products(
        session, principal, draft, body
    )
    await session.flush()
    return out

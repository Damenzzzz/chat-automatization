import uuid
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from pydantic import AwareDatetime, BaseModel, Field, StringConstraints, field_validator
from redis.asyncio import Redis
from sqlalchemy import case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.deps import Principal, TenantDb, require_role
from app.automations.registry import SERVICES
from app.automations.runner import ensure_row
from app.chains.events import emit
from app.core.ratelimit import limit
from app.core.redis import get_redis
from app.db.session import tenant_session
from app.llm import LLM, LLMError, get_llm
from app.mlclient import MLClient, get_ml_client
from app.models import Product, Tender, TenderSearch
from app.models.tender import TENDER_STAGES
from app.routers.leads import like_pattern
from app.search import search_products
from app.tenders.analysis import SPEC_LIMIT, EmptyAnalysisError, analyze
from app.tenders.calc import Calc, CalcLine, calc_from_json, calc_to_json, compute
from app.tenders.documents import known_documents, tender_documents
from app.tenders.schemas import MONEY_MAX, CalcIn, CalcLineOut, CalcOut, TenderDocumentOut
from app.tenders.service import REMEMBER_SECONDS
from app.tenders.source import TenderSource, get_source
from app.tenders.sync import crawl

router = APIRouter(prefix="/tenders", tags=["tenders"])

Member = Annotated[Principal, Depends(require_role("owner", "manager"))]
Owner = Annotated[Principal, Depends(require_role("owner"))]
Stage = Literal["new", "watching", "preparing", "submitted", "won", "lost", "skipped"]
ManualPortal = Literal["samruk", "mitwork", "other"]
Sort = Literal["new", "deadline"]
SEARCH_LIMIT = 20
CHECKS_PER_HOUR = 6
ANALYSES_PER_HOUR = 30
PRODUCT_MATCHES = 5
# Общий порог поиска мягкий: он рассчитан на покупателя. Здесь чужой товар только мешает.
PRODUCT_MIN_SCORE = 0.01
DECIDED = ("won", "lost")
OPEN_STAGES = ("new", "watching", "preparing", "submitted")

Word = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=100)]
Region = Annotated[str, StringConstraints(strip_whitespace=True, pattern=r"^\d{2,9}$")]
Money = Annotated[int, Field(ge=0, le=MONEY_MAX)]


class TenderChecklistItem(BaseModel):
    text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
    done: bool = False
    document_id: uuid.UUID | None = None


class TenderFile(BaseModel):
    name: str
    url: str


class TenderRow(BaseModel):
    id: uuid.UUID
    source: str
    portal: str
    title: str
    lot_number: str | None
    announce_number: str | None
    customer_name: str | None
    amount_kzt: int | None
    deadline_at: datetime | None
    stage: str
    our_price_kzt: int | None
    search_id: uuid.UUID | None
    url: str | None
    created_at: datetime


class TenderOut(TenderRow):
    description: str | None
    customer_bin: str | None
    quantity: Decimal | None
    kato: list[str]
    place: str | None
    method: str | None
    portal_status: str | None
    published_at: datetime | None
    files: list[TenderFile]
    cost_kzt: int | None
    note: str | None
    checklist: list[TenderChecklistItem]
    analysis: dict[str, Any] | None
    search_name: str | None
    updated_at: datetime
    calc: CalcOut | None
    result_amount_kzt: int | None
    loss_reason: str | None
    decided_at: datetime | None
    documents: list[TenderDocumentOut]


class TenderStageCounts(BaseModel):
    new: int
    watching: int
    preparing: int
    submitted: int
    won: int
    lost: int
    skipped: int


class TenderList(BaseModel):
    items: list[TenderRow]
    total: int
    counts: TenderStageCounts


def http_url(value: str | None) -> str | None:
    if value is None:
        return None
    text = value.strip()
    if not text:
        return None
    if not text.lower().startswith(("https://", "http://")) or any(c.isspace() for c in text):
        raise ValueError("url_invalid")
    return text


class TenderPatch(BaseModel):
    stage: Stage | None = None
    our_price_kzt: Money | None = None
    cost_kzt: Money | None = None
    note: str | None = Field(default=None, max_length=5000)
    checklist: list[TenderChecklistItem] | None = Field(default=None, max_length=50)
    result_amount_kzt: Money | None = None
    loss_reason: str | None = Field(default=None, max_length=500)
    title: str | None = Field(default=None, min_length=3, max_length=1000)
    description: str | None = Field(default=None, max_length=20_000)
    customer_name: str | None = Field(default=None, max_length=500)
    customer_bin: str | None = Field(default=None, pattern=r"^\d{12}$")
    amount_kzt: Money | None = None
    place: str | None = Field(default=None, max_length=300)
    deadline_at: AwareDatetime | None = None
    url: str | None = Field(default=None, max_length=2048)

    @field_validator("url")
    @classmethod
    def check_url(cls, value: str | None) -> str | None:
        return http_url(value)


MANUAL_FIELDS = (
    "title",
    "description",
    "customer_name",
    "customer_bin",
    "amount_kzt",
    "place",
    "deadline_at",
    "url",
)


class TenderCreate(BaseModel):
    portal: ManualPortal
    title: str = Field(min_length=3, max_length=1000)
    description: str | None = Field(default=None, max_length=20_000)
    lot_number: str | None = Field(default=None, max_length=64)
    announce_number: str | None = Field(default=None, max_length=64)
    customer_name: str | None = Field(default=None, max_length=500)
    customer_bin: str | None = Field(default=None, pattern=r"^\d{12}$")
    amount_kzt: Money | None = None
    place: str | None = Field(default=None, max_length=300)
    deadline_at: AwareDatetime | None = None
    url: str | None = Field(default=None, max_length=2048)
    stage: Stage = "watching"

    @field_validator("url")
    @classmethod
    def check_url(cls, value: str | None) -> str | None:
        return http_url(value)


class TenderSearchBase(BaseModel):
    @field_validator("keywords", "minus_words", "regions", check_fields=False)
    @classmethod
    def unique(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return None
        seen: list[str] = []
        for item in value:
            text = " ".join(item.split())
            if text.lower() not in (s.lower() for s in seen):
                seen.append(text)
        return seen


class TenderSearchIn(TenderSearchBase):
    name: str = Field(min_length=1, max_length=120)
    keywords: list[Word] = Field(min_length=1, max_length=10)
    minus_words: list[Word] = Field(default_factory=list, max_length=20)
    regions: list[Region] = Field(default_factory=list, max_length=20)
    amount_min: Money | None = None
    amount_max: Money | None = None
    is_active: bool = True


class TenderSearchPatch(TenderSearchBase):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    keywords: list[Word] | None = Field(default=None, min_length=1, max_length=10)
    minus_words: list[Word] | None = Field(default=None, max_length=20)
    regions: list[Region] | None = Field(default=None, max_length=20)
    amount_min: Money | None = None
    amount_max: Money | None = None
    is_active: bool | None = None


class TenderSearchOut(BaseModel):
    id: uuid.UUID
    name: str
    keywords: list[str]
    minus_words: list[str]
    regions: list[str]
    amount_min: int | None
    amount_max: int | None
    is_active: bool
    last_checked_at: datetime | None
    found: int
    created_at: datetime


class TenderSourceOut(BaseModel):
    connected: bool
    portal: str
    checked_at: datetime | None
    analysis: bool


class TenderCheckOut(BaseModel):
    searches: int
    found: int
    new: int
    errors: int


class TenderAnalyzeIn(BaseModel):
    spec_text: str | None = Field(default=None, max_length=SPEC_LIMIT)


class TenderProduct(BaseModel):
    id: uuid.UUID
    name: str
    sku: str | None
    price: int | None
    stock: int | None


def row_out(tender: Tender) -> TenderRow:
    return TenderRow.model_validate(tender, from_attributes=True)


def calc_out(tender: Tender) -> CalcOut | None:
    if not tender.calc:
        return None
    calc = calc_from_json(tender.calc)
    result = compute(calc, tender.amount_kzt)
    return CalcOut(
        lines=[
            CalcLineOut(
                product_id=line.product_id,
                name=line.name,
                unit=line.unit,
                quantity=line.quantity,
                unit_cost_kzt=line.unit_cost_kzt,
                spec=line.spec,
                cost_kzt=item.cost_kzt,
                offer_kzt=item.offer_kzt,
                unit_price=item.unit_price,
            )
            for line, item in zip(calc.lines, result.lines, strict=True)
        ],
        delivery_kzt=calc.delivery_kzt,
        taxes_kzt=calc.taxes_kzt,
        other_kzt=calc.other_kzt,
        margin_percent=calc.margin_percent,
        goods_kzt=result.goods_kzt,
        cost_kzt=result.cost_kzt,
        offer_kzt=result.offer_kzt,
        profit_kzt=result.profit_kzt,
        reserve_kzt=result.reserve_kzt,
        over_amount=result.over_amount,
    )


def tender_out(
    tender: Tender, search_name: str | None, documents: list[TenderDocumentOut]
) -> TenderOut:
    return TenderOut(
        **row_out(tender).model_dump(),
        description=tender.description,
        customer_bin=tender.customer_bin,
        quantity=tender.quantity,
        kato=list(tender.kato or []),
        place=tender.place,
        method=tender.method,
        portal_status=tender.portal_status,
        published_at=tender.published_at,
        files=[TenderFile.model_validate(item) for item in tender.files or []],
        cost_kzt=tender.cost_kzt,
        note=tender.note,
        checklist=[TenderChecklistItem.model_validate(item) for item in tender.checklist or []],
        analysis=tender.analysis,
        search_name=search_name,
        updated_at=tender.updated_at,
        calc=calc_out(tender),
        result_amount_kzt=tender.result_amount_kzt,
        loss_reason=tender.loss_reason,
        decided_at=tender.decided_at,
        documents=documents,
    )


async def load_tender(db: AsyncSession, tender_id: uuid.UUID) -> Tender:
    tender = await db.get(Tender, tender_id)
    if tender is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "tender_not_found")
    return tender


async def detail(db: AsyncSession, tender: Tender) -> TenderOut:
    await db.flush()
    await db.refresh(tender)
    name = None
    if tender.search_id:
        name = await db.scalar(select(TenderSearch.name).where(TenderSearch.id == tender.search_id))
    documents = await tender_documents(db, tender, datetime.now(UTC))
    return tender_out(tender, name, documents)


def check_range(amount_min: int | None, amount_max: int | None) -> None:
    if amount_min is not None and amount_max is not None and amount_min > amount_max:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "amount_range_invalid")


async def search_out(db: AsyncSession, search: TenderSearch) -> TenderSearchOut:
    found = await db.scalar(
        select(func.count()).select_from(Tender).where(Tender.search_id == search.id)
    )
    return TenderSearchOut(
        id=search.id,
        name=search.name,
        keywords=search.keywords,
        minus_words=search.minus_words,
        regions=search.regions,
        amount_min=search.amount_min,
        amount_max=search.amount_max,
        is_active=search.is_active,
        last_checked_at=search.last_checked_at,
        found=int(found or 0),
        created_at=search.created_at,
    )


async def load_search(db: AsyncSession, search_id: uuid.UUID) -> TenderSearch:
    search = await db.get(TenderSearch, search_id)
    if search is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "tender_search_not_found")
    return search


def require_source() -> TenderSource:
    source = get_source()
    if source is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "tenders_source_missing")
    return source


@router.get("/source")
async def source_state(
    principal: Member, db: TenantDb, llm: Annotated[LLM | None, Depends(get_llm)]
) -> TenderSourceOut:
    checked = await db.scalar(select(func.max(TenderSearch.last_checked_at)))
    return TenderSourceOut(
        connected=get_source() is not None,
        portal="goszakup",
        checked_at=checked,
        analysis=llm is not None,
    )


@router.get("/searches")
async def list_searches(principal: Member, db: TenantDb) -> list[TenderSearchOut]:
    rows = await db.scalars(select(TenderSearch).order_by(TenderSearch.created_at))
    return [await search_out(db, search) for search in rows]


@router.post("/searches", status_code=status.HTTP_201_CREATED)
async def create_search(body: TenderSearchIn, principal: Owner, db: TenantDb) -> TenderSearchOut:
    check_range(body.amount_min, body.amount_max)
    count = await db.scalar(select(func.count()).select_from(TenderSearch))
    if int(count or 0) >= SEARCH_LIMIT:
        raise HTTPException(status.HTTP_409_CONFLICT, "tender_search_limit")
    search = TenderSearch(tenant_id=principal.tenant_id, **body.model_dump())
    db.add(search)
    await ensure_row(db, principal.tenant_id, SERVICES["tenders"])
    await db.flush()
    await db.refresh(search)
    return await search_out(db, search)


@router.patch("/searches/{search_id}")
async def update_search(
    search_id: uuid.UUID, body: TenderSearchPatch, principal: Owner, db: TenantDb
) -> TenderSearchOut:
    search = await load_search(db, search_id)
    changes = body.model_dump(exclude_unset=True)
    for key in ("name", "keywords", "minus_words", "regions", "is_active"):
        if key in changes and changes[key] is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{key}_required")
    check_range(
        changes.get("amount_min", search.amount_min), changes.get("amount_max", search.amount_max)
    )
    for key, value in changes.items():
        setattr(search, key, value)
    await db.flush()
    await db.refresh(search)
    return await search_out(db, search)


@router.delete("/searches/{search_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_search(search_id: uuid.UUID, principal: Owner, db: TenantDb) -> Response:
    await db.delete(await load_search(db, search_id))
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/check")
async def check_now(
    principal: Member, db: TenantDb, redis: Annotated[Redis, Depends(get_redis)]
) -> TenderCheckOut:
    source = require_source()
    await limit(redis, f"tenders-check:{principal.tenant_id}", CHECKS_PER_HOUR, 3600)
    result = await crawl(db, principal.tenant_id, source, datetime.now(UTC))
    if result.denied:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "tenders_source_denied")
    for item in result.new:
        # Человек и так видит новые лоты на экране — по расписанию о них уже не пишем.
        await redis.set(f"tender-new:{item.id}", "1", ex=REMEMBER_SECONDS)
    return TenderCheckOut(
        searches=result.searches, found=result.found, new=len(result.new), errors=result.errors
    )


@router.get("")
async def list_tenders(
    principal: Member,
    db: TenantDb,
    stage: Stage | None = None,
    q: Annotated[str | None, Query(max_length=100)] = None,
    search_id: uuid.UUID | None = None,
    sort: Sort = "new",
    deadline_from: AwareDatetime | None = None,
    deadline_to: AwareDatetime | None = None,
    open_only: bool = False,
    limit_: Annotated[int, Query(alias="limit", ge=1, le=100)] = 30,
    offset: Annotated[int, Query(ge=0, le=10_000)] = 0,
) -> TenderList:
    conditions: list[Any] = []
    if stage:
        conditions.append(Tender.stage == stage)
    if search_id:
        conditions.append(Tender.search_id == search_id)
    if deadline_from:
        conditions.append(Tender.deadline_at >= deadline_from)
    if deadline_to:
        conditions.append(Tender.deadline_at < deadline_to)
    if open_only:
        conditions.append(Tender.stage.in_(OPEN_STAGES))
    if q and q.strip():
        pattern = like_pattern(q.strip())
        conditions.append(
            or_(
                Tender.title.ilike(pattern),
                Tender.customer_name.ilike(pattern),
                Tender.lot_number.ilike(pattern),
                Tender.announce_number.ilike(pattern),
                Tender.customer_bin.like(pattern),
            )
        )
    expired = case((Tender.deadline_at < datetime.now(UTC), 1), else_=0)
    order = (
        (expired, Tender.deadline_at.asc().nulls_last(), Tender.created_at.desc(), Tender.id)
        if sort == "deadline"
        else (Tender.created_at.desc(), Tender.id)
    )
    rows = await db.scalars(
        select(Tender).where(*conditions).order_by(*order).limit(limit_).offset(offset)
    )
    total = await db.scalar(select(func.count()).select_from(Tender).where(*conditions))
    counted = (
        await db.execute(select(*(func.count(case((Tender.stage == s, 1))) for s in TENDER_STAGES)))
    ).one()
    return TenderList(
        items=[row_out(tender) for tender in rows],
        total=int(total or 0),
        counts=TenderStageCounts(**dict(zip(TENDER_STAGES, counted, strict=True))),
    )


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_tender(body: TenderCreate, principal: Member, db: TenantDb) -> TenderOut:
    tender = Tender(
        tenant_id=principal.tenant_id,
        source="manual",
        external_id=uuid.uuid4().hex,
        kato=[],
        files=[],
        checklist=[],
        **body.model_dump(),
    )
    db.add(tender)
    return await detail(db, tender)


@router.get("/{tender_id}")
async def get_tender(tender_id: uuid.UUID, principal: Member, db: TenantDb) -> TenderOut:
    return await detail(db, await load_tender(db, tender_id))


@router.patch("/{tender_id}")
async def update_tender(
    tender_id: uuid.UUID, body: TenderPatch, principal: Member, db: TenantDb
) -> TenderOut:
    tender = await load_tender(db, tender_id)
    changes = body.model_dump(exclude_unset=True)
    portal = [key for key in MANUAL_FIELDS if key in changes]
    if portal and tender.source != "manual":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "tender_portal_field")
    if "title" in changes and changes["title"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "title_required")
    if "stage" in changes and changes["stage"] is None:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "stage_required")
    if "checklist" in changes:
        items = body.checklist or []
        wanted = {item.document_id for item in items if item.document_id}
        if wanted - await known_documents(db, tender.id, wanted):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "tender_document_not_found")
        changes["checklist"] = [item.model_dump(mode="json") for item in items]
    if "loss_reason" in changes:
        changes["loss_reason"] = " ".join((changes["loss_reason"] or "").split()) or None
    won = changes.get("stage") == "won" and tender.stage != "won"
    if changes.get("stage") and changes["stage"] != tender.stage:
        changes["decided_at"] = datetime.now(UTC) if changes["stage"] in DECIDED else None
    for key, value in changes.items():
        setattr(tender, key, value)
    if won:
        emit(db, "tender.won", tender, {"amount_kzt": tender.result_amount_kzt})
    return await detail(db, tender)


@router.put("/{tender_id}/calc")
async def save_calc(
    tender_id: uuid.UUID, body: CalcIn, principal: Member, db: TenantDb
) -> TenderOut:
    tender = await load_tender(db, tender_id)
    products = {line.product_id for line in body.lines if line.product_id}
    if products:
        found = set(await db.scalars(select(Product.id).where(Product.id.in_(products))))
        if products - found:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "product_not_found")
    calc = Calc(
        lines=tuple(
            CalcLine(
                name=line.name,
                quantity=line.quantity,
                unit_cost_kzt=line.unit_cost_kzt,
                unit=line.unit,
                spec=line.spec,
                product_id=line.product_id,
            )
            for line in body.lines
        ),
        delivery_kzt=body.delivery_kzt,
        taxes_kzt=body.taxes_kzt,
        other_kzt=body.other_kzt,
        margin_percent=body.margin_percent,
    )
    result = compute(calc, tender.amount_kzt)
    if result.offer_kzt > MONEY_MAX:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "tender_calc_too_large")
    tender.calc = calc_to_json(calc)
    tender.our_price_kzt = result.offer_kzt
    tender.cost_kzt = result.cost_kzt
    return await detail(db, tender)


@router.delete("/{tender_id}/calc")
async def clear_calc(tender_id: uuid.UUID, principal: Member, db: TenantDb) -> TenderOut:
    tender = await load_tender(db, tender_id)
    tender.calc = None
    return await detail(db, tender)


@router.post("/{tender_id}/analyze")
async def analyze_tender(
    tender_id: uuid.UUID,
    principal: Member,
    db: TenantDb,
    redis: Annotated[Redis, Depends(get_redis)],
    llm: Annotated[LLM | None, Depends(get_llm)],
    body: TenderAnalyzeIn | None = None,
) -> TenderOut:
    tender = await load_tender(db, tender_id)
    if llm is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "llm_unavailable")
    await limit(redis, f"tender-analysis:{principal.tenant_id}", ANALYSES_PER_HOUR, 3600)
    try:
        tender.analysis = await analyze(
            llm, tender, body.spec_text if body else None, datetime.now(UTC)
        )
    except (LLMError, EmptyAnalysisError) as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, "llm_failed") from exc
    return await detail(db, tender)


@router.get("/{tender_id}/products")
async def matching_products(
    tender_id: uuid.UUID,
    principal: Member,
    ml: Annotated[MLClient, Depends(get_ml_client)],
) -> list[TenderProduct]:
    async with tenant_session(principal.tenant_id) as session:
        tender = await load_tender(session, tender_id)
    query = " ".join(tender.title.split())[:500]
    found = await search_products(
        principal.tenant_id, query, ml=ml, limit=PRODUCT_MATCHES, record=False
    )
    return [
        TenderProduct(id=hit.id, name=hit.name, sku=hit.sku, price=hit.price, stock=hit.stock)
        for hit in found.items
        if hit.exact or hit.score is None or hit.score >= PRODUCT_MIN_SCORE
    ]

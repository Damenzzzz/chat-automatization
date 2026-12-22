import uuid
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, Cookie, Depends, HTTPException, Query, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import CursorResult, select, text, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.attention import AdminAttentionOut, collect_attention
from app.admin.audit import AdminAuditPageOut, collect_audit
from app.admin.summary import AdminSummaryOut, collect_admin_summary
from app.admin.system import AdminSystemOut, collect_system_status
from app.analytics.period import Period, shop_timezone, timezone, today
from app.auth.cookies import ACCESS_COOKIE, set_access_cookie
from app.auth.deps import CurrentUser, Principal, require_role
from app.auth.tokens import AccessClaims, create_access_token, revoke_access_token
from app.billing.ledger import LedgerItemOut, get_balance, ledger_page_query, lock_ledger
from app.billing.pricing import load_pricing
from app.billing.usage import UsageDay, UsageTotal, collect_usage, summarize_usage
from app.cli import SATUSHY_TENANT_ID
from app.core.config import get_settings
from app.core.redis import get_redis
from app.db.session import tenant_session
from app.mlclient import MLClient, get_ml_client
from app.models import AuditLog, Conversation, LedgerEntry, Payment, PricingSettings, Tenant

router = APIRouter(prefix="/admin", tags=["admin"])

Admin = Annotated[Principal, Depends(require_role("admin"))]


class AdminTenantOut(BaseModel):
    id: uuid.UUID
    name: str
    status: Literal["onboarding", "active", "suspended"]
    created_at: datetime
    balance_kzt: int
    last_topup_at: datetime | None
    spent_30d_kzt: int


class AdminTenantsOut(BaseModel):
    items: list[AdminTenantOut]
    next_offset: int | None


class AdminLedgerItemOut(LedgerItemOut):
    id: uuid.UUID
    provider: str | None
    comment: str | None


class AdminLedgerPageOut(BaseModel):
    items: list[AdminLedgerItemOut]
    next_before: uuid.UUID | None


class AdminTenantUsageOut(BaseModel):
    date_from: date
    date_to: date
    timezone: str
    items: list[UsageDay]
    total: UsageTotal


@router.get("/summary")
async def summary(
    admin: Admin,
    days: Annotated[int, Query(ge=1, le=90)] = 30,
) -> AdminSummaryOut:
    zone = timezone()
    last = today(zone)
    period = Period(last - timedelta(days=days - 1), last, zone)
    async with tenant_session(admin.tenant_id) as session:
        return await collect_admin_summary(session, period)


@router.get("/attention")
async def attention(admin: Admin) -> AdminAttentionOut:
    async with tenant_session(admin.tenant_id) as session:
        return await collect_attention(session)


@router.get("/system")
async def system_status(
    admin: Admin,
    ml: Annotated[MLClient, Depends(get_ml_client)],
) -> AdminSystemOut:
    return await collect_system_status(admin.tenant_id, get_redis(), ml, get_settings())


@router.get("/audit")
async def audit_log(
    admin: Admin,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    before: Annotated[uuid.UUID | None, Query(description="Курсор next_before")] = None,
) -> AdminAuditPageOut:
    async with tenant_session(admin.tenant_id) as session:
        return await collect_audit(session, limit, before)


@router.get("/tenants")
async def list_tenants(
    admin: Admin,
    q: Annotated[str, Query(max_length=200)] = "",
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    offset: Annotated[int, Query(ge=0, le=2_147_483_647)] = 0,
) -> AdminTenantsOut:
    async with tenant_session(admin.tenant_id) as session:
        rows = (
            (
                await session.execute(
                    text(
                        "SELECT * FROM admin_list_tenants(:q, :limit, :offset) "
                        "ORDER BY created_at DESC, id DESC"
                    ),
                    {"q": q.strip(), "limit": limit + 1, "offset": offset},
                )
            )
            .mappings()
            .all()
        )
    return AdminTenantsOut(
        items=[AdminTenantOut.model_validate(row) for row in rows[:limit]],
        next_offset=offset + limit if len(rows) > limit else None,
    )


@router.get("/tenants/{tenant_id}/ledger")
async def tenant_ledger(
    tenant_id: uuid.UUID,
    admin: Admin,
    limit: Annotated[int, Query(ge=1, le=100)] = 25,
    before: Annotated[uuid.UUID | None, Query(description="Курсор next_before")] = None,
) -> AdminLedgerPageOut:
    async with tenant_session(tenant_id) as session:
        if await session.get(Tenant, tenant_id) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
        query = ledger_page_query(tenant_id, limit, before).add_columns(
            Payment.provider, LedgerEntry.comment
        )
        rows = (await session.execute(query)).mappings().all()
    return AdminLedgerPageOut(
        items=[AdminLedgerItemOut.model_validate(row) for row in rows[:limit]],
        next_before=rows[limit - 1]["id"] if len(rows) > limit else None,
    )


@router.get("/tenants/{tenant_id}/usage")
async def tenant_usage(
    tenant_id: uuid.UUID,
    admin: Admin,
    days: Annotated[int, Query(ge=1, le=90)] = 30,
) -> AdminTenantUsageOut:
    async with tenant_session(tenant_id) as session:
        tenant = await session.get(Tenant, tenant_id)
        if tenant is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
        zone = shop_timezone(tenant.timezone)
        last = today(zone)
        period = Period(last - timedelta(days=days - 1), last, zone)
        items, metrics = await collect_usage(session, tenant_id, period)
        pricing = await load_pricing(session)

    return AdminTenantUsageOut(
        date_from=period.first,
        date_to=period.last,
        timezone=str(zone),
        items=items,
        total=summarize_usage(metrics, pricing.kzt_per_usd),
    )


class ModelPriceIn(BaseModel):
    input_per_m: Decimal = Field(ge=0)
    output_per_m: Decimal = Field(ge=0)


class PricingIn(BaseModel):
    markup: Decimal = Field(default=Decimal(3), ge=3, max_digits=6, decimal_places=3)
    kzt_per_usd: Decimal | None = Field(default=None, gt=0, max_digits=10, decimal_places=4)
    model_prices: dict[str, ModelPriceIn] = Field(default_factory=dict)


class PricingOut(BaseModel):
    markup: Decimal
    kzt_per_usd: Decimal
    model_prices: dict[str, ModelPriceIn]


async def _pricing_out(session: AsyncSession) -> PricingOut:
    pricing = await load_pricing(session)
    return PricingOut(
        markup=pricing.markup,
        kzt_per_usd=pricing.kzt_per_usd,
        model_prices={
            model: ModelPriceIn(input_per_m=p.input_per_m, output_per_m=p.output_per_m)
            for model, p in pricing.model_prices.items()
        },
    )


async def _save_pricing(tenant_id: uuid.UUID, body: PricingIn, admin: Principal) -> PricingOut:
    values = {
        "markup": body.markup,
        "kzt_per_usd": body.kzt_per_usd,
        "model_prices": {
            model: {"input_per_m": str(p.input_per_m), "output_per_m": str(p.output_per_m)}
            for model, p in body.model_prices.items()
        },
    }
    async with tenant_session(tenant_id) as session:
        if await session.scalar(select(Tenant.id).where(Tenant.id == tenant_id)) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
        await session.execute(
            insert(PricingSettings)
            .values(tenant_id=tenant_id, **values)
            .on_conflict_do_update(index_elements=[PricingSettings.tenant_id], set_=values)
        )
        session.add(
            AuditLog(
                tenant_id=tenant_id,
                actor_id=admin.user_id,
                action="pricing.update",
                details={"markup": str(body.markup), "kzt_per_usd": str(body.kzt_per_usd)},
            )
        )
        await session.flush()
        return await _pricing_out(session)


@router.get("/pricing")
async def get_pricing(admin: Admin) -> PricingOut:
    async with tenant_session(SATUSHY_TENANT_ID) as session:
        return await _pricing_out(session)


@router.put("/pricing")
async def put_pricing(body: PricingIn, admin: Admin) -> PricingOut:
    return await _save_pricing(SATUSHY_TENANT_ID, body, admin)


@router.put("/tenants/{tenant_id}/pricing")
async def put_tenant_pricing(tenant_id: uuid.UUID, body: PricingIn, admin: Admin) -> PricingOut:
    return await _save_pricing(tenant_id, body, admin)


class TopupIn(BaseModel):
    amount_kzt: int | None = Field(default=None, gt=0, le=1_000_000_000)
    invoice_no: str | None = Field(default=None, max_length=64)
    provider: Literal["invoice", "kaspi"] = "invoice"
    comment: str | None = Field(default=None, max_length=500)


class TopupOut(BaseModel):
    payment_id: uuid.UUID
    invoice_no: str | None
    amount_kzt: int
    balance_kzt: int
    resumed_conversations: int


async def _payment_for_topup(session: AsyncSession, tenant_id: uuid.UUID, body: TopupIn) -> Payment:
    if body.invoice_no is None:
        if body.amount_kzt is None:
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "amount_required")
        created = Payment(tenant_id=tenant_id, provider=body.provider, amount_kzt=body.amount_kzt)
        session.add(created)
        return created
    payment = await session.scalar(
        select(Payment).where(Payment.invoice_no == body.invoice_no).with_for_update()
    )
    if payment is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "invoice_not_found")
    if payment.status == "paid":
        raise HTTPException(status.HTTP_409_CONFLICT, "invoice_already_paid")
    if payment.status != "pending":
        raise HTTPException(status.HTTP_409_CONFLICT, "invoice_not_payable")
    if body.amount_kzt is not None and body.amount_kzt != payment.amount_kzt:
        raise HTTPException(status.HTTP_409_CONFLICT, "amount_mismatch")
    return payment


@router.post("/tenants/{tenant_id}/topup", status_code=status.HTTP_201_CREATED)
async def topup(tenant_id: uuid.UUID, body: TopupIn, admin: Admin) -> TopupOut:
    async with tenant_session(tenant_id) as session:
        if await session.scalar(select(Tenant.id).where(Tenant.id == tenant_id)) is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
        await lock_ledger(session, tenant_id)
        payment = await _payment_for_topup(session, tenant_id, body)
        payment.status = "paid"
        payment.paid_at = datetime.now(UTC)
        payment.confirmed_by = admin.user_id
        await session.flush()
        session.add(
            LedgerEntry(
                tenant_id=tenant_id,
                type="topup",
                amount_kzt=payment.amount_kzt,
                payment_id=payment.id,
                comment=body.comment,
            )
        )
        session.add(
            AuditLog(
                tenant_id=tenant_id,
                actor_id=admin.user_id,
                action="billing.topup",
                details={"amount_kzt": payment.amount_kzt, "invoice_no": payment.invoice_no},
            )
        )
        await session.flush()
        current = await get_balance(session)
        resumed = 0
        if current > 0:
            result = await session.execute(
                update(Conversation)
                .where(Conversation.paused_reason == "no_balance", Conversation.mode == "human")
                .values(mode="bot", paused_reason=None)
            )
            resumed = cast("CursorResult[Any]", result).rowcount
        return TopupOut(
            payment_id=payment.id,
            invoice_no=payment.invoice_no,
            amount_kzt=payment.amount_kzt,
            balance_kzt=current,
            resumed_conversations=resumed,
        )


class ImpersonationOut(BaseModel):
    tenant_id: uuid.UUID
    tenant_name: str


class TenantStatusIn(BaseModel):
    status: Literal["active", "suspended"]


@router.put("/tenants/{tenant_id}/status")
async def set_tenant_status(
    tenant_id: uuid.UUID, body: TenantStatusIn, admin: Admin
) -> dict[str, str]:
    if tenant_id == SATUSHY_TENANT_ID:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "internal_tenant")
    async with tenant_session(tenant_id) as session:
        tenant = await session.scalar(select(Tenant).where(Tenant.id == tenant_id))
        if tenant is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
        tenant.status = body.status
        session.add(
            AuditLog(
                tenant_id=tenant_id,
                actor_id=admin.user_id,
                action=f"tenant.{body.status}",
            )
        )
    return {"status": body.status}


@router.post("/impersonate/{tenant_id}")
async def impersonate(tenant_id: uuid.UUID, admin: Admin, response: Response) -> ImpersonationOut:
    async with tenant_session(tenant_id) as session:
        tenant = await session.scalar(select(Tenant).where(Tenant.id == tenant_id))
        if tenant is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "tenant_not_found")
        session.add(
            AuditLog(
                tenant_id=tenant_id,
                actor_id=admin.user_id,
                action="impersonation.start",
                details={"admin_tenant_id": str(admin.home_tenant_id)},
            )
        )
        name = tenant.name

    claims = AccessClaims(admin.user_id, admin.home_tenant_id, admin.role, impersonating=tenant_id)
    set_access_cookie(response, create_access_token(claims, get_settings()), get_settings())
    return ImpersonationOut(tenant_id=tenant_id, tenant_name=name)


@router.delete("/impersonate", status_code=status.HTTP_204_NO_CONTENT)
async def stop_impersonation(
    principal: CurrentUser,
    response: Response,
    access: Annotated[str | None, Cookie(alias=ACCESS_COOKIE)] = None,
) -> None:
    if principal.actor_id is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "not_impersonating")
    await revoke_access_token(get_redis(), access, get_settings())
    async with tenant_session(principal.tenant_id) as session:
        session.add(
            AuditLog(
                tenant_id=principal.tenant_id,
                actor_id=principal.actor_id,
                action="impersonation.stop",
            )
        )
    claims = AccessClaims(principal.actor_id, principal.home_tenant_id, "admin")
    set_access_cookie(response, create_access_token(claims, get_settings()), get_settings())

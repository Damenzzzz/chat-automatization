import structlog
from fastapi import FastAPI, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.core.body_limit import BodyLimitMiddleware
from app.core.config import get_settings
from app.core.crypto import CryptoError
from app.core.logging import configure_logging
from app.core.monitoring import init_monitoring
from app.core.redis import get_redis
from app.db.session import get_engine
from app.routers import (
    admin,
    analytics,
    assemble,
    auth,
    automations,
    billing,
    booking,
    bot_profile,
    bot_state,
    campaigns,
    catalog,
    catalog_sheets,
    chains,
    channels,
    conversations,
    customers,
    debug,
    demo,
    ingest_jobs,
    integrations,
    kb,
    leads,
    me,
    notifications,
    posts,
    products,
    sandbox,
    shop,
    team,
    templates,
    tender_office,
    tenders,
    unanswered,
    webhooks,
    widget,
)

log = structlog.get_logger()


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.log_level, json=settings.env == "prod")
    init_monitoring(settings, "api")

    docs = settings.env != "prod"
    app = FastAPI(
        title="Satushy API",
        version="0.1.0",
        docs_url="/docs" if docs else None,
        redoc_url=None,
        openapi_url="/openapi.json" if docs else None,
    )
    app.add_middleware(BodyLimitMiddleware)

    @app.get("/health", tags=["system"])
    async def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/ready", tags=["system"])
    async def ready() -> JSONResponse:
        checks = {"postgres": False, "redis": False}
        try:
            async with get_engine().connect() as conn:
                await conn.execute(text("SELECT 1"))
            checks["postgres"] = True
            checks["redis"] = bool(await get_redis().ping())
        except Exception:
            log.exception("ready.failed")
        code = status.HTTP_200_OK if all(checks.values()) else status.HTTP_503_SERVICE_UNAVAILABLE
        return JSONResponse(checks, status_code=code)

    @app.exception_handler(CryptoError)
    async def crypto_error(request: Request, exc: CryptoError) -> JSONResponse:
        return JSONResponse(
            {"detail": "encryption_not_configured"},
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    app.include_router(auth.router)
    app.include_router(me.router)
    app.include_router(team.router)
    app.include_router(admin.router)
    app.include_router(catalog.router)
    app.include_router(catalog_sheets.router)
    app.include_router(ingest_jobs.router)
    app.include_router(debug.router)
    app.include_router(sandbox.router)
    app.include_router(bot_profile.router)
    app.include_router(assemble.router)
    app.include_router(bot_state.router)
    app.include_router(bot_profile.niches_router)
    app.include_router(analytics.router)
    app.include_router(unanswered.router)
    app.include_router(billing.router)
    app.include_router(notifications.router)
    app.include_router(channels.router)
    app.include_router(conversations.router)
    app.include_router(customers.router)
    app.include_router(campaigns.router)
    app.include_router(posts.router)
    app.include_router(templates.router)
    app.include_router(leads.router)
    app.include_router(integrations.router)
    app.include_router(automations.router)
    app.include_router(chains.router)
    app.include_router(tender_office.router)
    app.include_router(booking.router)
    app.include_router(tenders.router)
    app.include_router(products.router)
    app.include_router(kb.router)
    app.include_router(shop.router)
    app.include_router(webhooks.router)
    app.include_router(widget.router)
    app.include_router(demo.router)
    return app


app = create_app()

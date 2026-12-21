import secrets
import uuid

from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.agent.tools import ToolBox
from app.core.crypto import encrypt_json
from app.core.queue import get_queue
from app.db.session import tenant_session
from app.integrations.delivery import DELIVER_WEBHOOK
from app.integrations.events import enqueue_leads
from app.models import Conversation, Lead, LeadWebhook
from app.seed import DEMO_TENANT_ID
from tests.agent_helpers import make_conversation
from tests.conftest import RecordingQueue, random_phone
from tests.fake_ml import FakeML, make_shop


async def configure(tenant: uuid.UUID) -> None:
    async with tenant_session(tenant) as db:
        db.add(
            LeadWebhook(
                tenant_id=tenant,
                url="https://1.1.1.1/hook",
                secret_enc=encrypt_json({"secret": secrets.token_urlsafe(32)}),
                is_active=True,
                events=["lead.created", "lead.status_changed"],
            )
        )


class CommittedQueue(RecordingQueue):
    def __init__(self, expected_status: str) -> None:
        super().__init__()
        self.expected_status = expected_status

    async def enqueue(
        self,
        function: str,
        *args: object,
        job_id: str | None = None,
        defer_by: float | None = None,
    ) -> None:
        if function == DELIVER_WEBHOOK:
            tenant, _, lead_id, delivery_id = args
            assert job_id == str(uuid.UUID(str(delivery_id)))
            async with tenant_session(uuid.UUID(str(tenant))) as db:
                lead = await db.get(Lead, uuid.UUID(str(lead_id)))
                assert lead is not None and lead.status == self.expected_status
        await super().enqueue(function, *args, job_id=job_id, defer_by=defer_by)


async def test_create_only_real_new_leads(owner_engine: AsyncEngine) -> None:
    tenant = await make_shop(owner_engine, [{"sku": "A1", "name": "Букет", "price": 300}])
    _, live = await make_conversation(owner_engine, tenant)
    _, sandbox = await make_conversation(owner_engine, tenant)
    await configure(tenant)
    queue = CommittedQueue("new")
    phone = random_phone()
    tools = ToolBox(tenant, live, FakeML(), queue)
    await tools.create_lead([{"sku": "A1"}], phone)
    await tools.create_lead([{"sku": "A1"}], phone, contact_name="Покупатель")
    await ToolBox(tenant, sandbox, FakeML(), queue, sandbox=True).create_lead(
        [{"sku": "A1"}], phone
    )
    events = [args for name, args in queue.jobs if name == DELIVER_WEBHOOK]
    assert len(events) == 1
    assert events[0][:2] == (str(tenant), "lead.created")


async def test_patch_and_bulk_after_commit(
    client: AsyncClient, app: FastAPI, owner: uuid.UUID, owner_engine: AsyncEngine
) -> None:
    await configure(owner)
    _, live = await make_conversation(owner_engine, owner)
    _, sandbox = await make_conversation(owner_engine, owner)
    async with tenant_session(owner) as db:
        room = await db.get(Conversation, sandbox)
        assert room is not None
        room.sandbox = True
        first = Lead(tenant_id=owner, conversation_id=live)
        second = Lead(tenant_id=owner, conversation_id=live)
        test = Lead(tenant_id=owner, conversation_id=sandbox)
        db.add_all([first, second, test])
        await db.flush()

    queue = CommittedQueue("done")
    app.dependency_overrides[get_queue] = lambda: queue
    invalid = await client.patch(
        f"/leads/{first.id}", json={"status": "done", "cancel_reason": "price"}
    )
    assert invalid.status_code == 409 and queue.jobs == []
    for _ in range(2):
        assert (await client.patch(f"/leads/{first.id}", json={"status": "done"})).is_success
    assert (
        await client.post(
            "/leads/bulk",
            json={"ids": [str(row.id) for row in (first, second, test)], "status": "done"},
        )
    ).is_success
    assert [args[1:3] for _, args in queue.jobs] == [
        ("lead.status_changed", str(first.id)),
        ("lead.status_changed", str(second.id)),
    ]


async def test_demo_never_enqueues(owner_engine: AsyncEngine) -> None:
    async with owner_engine.begin() as conn:
        await conn.execute(
            text("INSERT INTO tenants (id, name) VALUES (:id, 'Демо') ON CONFLICT DO NOTHING"),
            {"id": DEMO_TENANT_ID},
        )
    _, conversation = await make_conversation(owner_engine, DEMO_TENANT_ID)
    async with tenant_session(DEMO_TENANT_ID) as db:
        lead = Lead(tenant_id=DEMO_TENANT_ID, conversation_id=conversation)
        db.add(lead)
        await db.flush()
    await configure(DEMO_TENANT_ID)
    queue = RecordingQueue()
    await enqueue_leads(queue, DEMO_TENANT_ID, "lead.created", [lead.id])
    assert queue.jobs == []

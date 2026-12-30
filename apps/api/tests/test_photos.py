import io
import uuid
from typing import Any

import pytest
from PIL import Image
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.storage import MemoryStorage
from app.photos import PhotoError, photo_id_for, purge_photos, read_photo, save_photo
from tests.agent_helpers import make_conversation


def jpeg(size: tuple[int, int] = (320, 240), color: str = "pink") -> bytes:
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, "JPEG")
    return out.getvalue()


async def age(engine: AsyncEngine, photo_id: uuid.UUID, days: int) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text("UPDATE photos SET created_at = now() - make_interval(days => :d) WHERE id = :i"),
            {"d": days, "i": photo_id},
        )


async def test_photo_is_shrunk_and_stored_under_its_shop(
    owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    photo_id = photo_id_for("c", 1)

    item = await save_photo(storage, tenant_id, photo_id, jpeg((3200, 1600)), conversation_id)
    await save_photo(storage, tenant_id, photo_id, jpeg((3200, 1600)), conversation_id)

    assert item == {"kind": "image", "photo_id": str(photo_id), "width": 1600, "height": 800}
    assert list(storage.objects) == [f"photos/{tenant_id}/{photo_id}.jpg"]
    assert Image.open(io.BytesIO(await read_photo(storage, tenant_id, photo_id))).width == 1600


async def test_photo_of_another_shop_is_not_readable(
    owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    stranger, _ = await make_conversation(owner_engine)
    photo_id = uuid.uuid4()
    await save_photo(storage, tenant_id, photo_id, jpeg(), conversation_id)

    with pytest.raises(PhotoError, match="photo_not_found"):
        await read_photo(storage, stranger, photo_id)


async def test_old_and_orphaned_photos_are_removed_with_files(
    owner_engine: AsyncEngine, storage: MemoryStorage
) -> None:
    tenant_id, conversation_id = await make_conversation(owner_engine)
    _, deleted_dialog = await make_conversation(owner_engine, tenant_id)
    ids: dict[str, uuid.UUID] = {}
    for name, dialog, days in (
        ("fresh", conversation_id, 5),
        ("old", conversation_id, 91),
        ("orphan", deleted_dialog, 2),
        ("just_uploaded", None, 0),
    ):
        ids[name] = uuid.uuid4()
        await save_photo(storage, tenant_id, ids[name], jpeg(), dialog)
        await age(owner_engine, ids[name], days)
    async with owner_engine.begin() as conn:
        await conn.execute(text("DELETE FROM conversations WHERE id = :c"), {"c": deleted_dialog})

    await purge_photos(storage, 90)

    kept = {f"photos/{tenant_id}/{ids[name]}.jpg" for name in ("fresh", "just_uploaded")}
    assert set(storage.objects) == kept
    async with owner_engine.connect() as conn:
        rows = await conn.scalars(
            text("SELECT id FROM photos WHERE tenant_id = :t"), {"t": tenant_id}
        )
        assert set(rows) == {ids["fresh"], ids["just_uploaded"]}


async def test_row_survives_when_file_is_not_deleted(owner_engine: AsyncEngine) -> None:
    class Broken(MemoryStorage):
        async def delete(self, key: str) -> None:
            raise KeyError(key)

    storage: Any = Broken()
    tenant_id, conversation_id = await make_conversation(owner_engine)
    photo_id = uuid.uuid4()
    await save_photo(storage, tenant_id, photo_id, jpeg(), conversation_id)
    await age(owner_engine, photo_id, 100)

    await purge_photos(storage, 90)

    assert await read_photo(storage, tenant_id, photo_id)
    await purge_photos(MemoryStorage(), 90)
    with pytest.raises(PhotoError):
        await read_photo(storage, tenant_id, photo_id)

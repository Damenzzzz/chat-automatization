from dataclasses import dataclass, field
from typing import Any

from app.catalog.normalize import sku_norm
from app.models import Product
from app.search.types import ProductHit

DETAILS_LIMIT = 300


def clip(value: str, limit: int = DETAILS_LIMIT) -> str:
    value = " ".join(value.split())
    return value if len(value) <= limit else value[: limit - 1].rstrip() + "…"


def product_details(description: str | None, attributes: dict[str, Any] | None) -> dict[str, str]:
    details: dict[str, str] = {}
    pairs = [
        f"{k}: {v}"
        for k, v in (attributes or {}).items()
        if (v.strip() if isinstance(v, str) else v not in (None, [], {}))
    ]
    if pairs:
        details["attributes"] = clip("; ".join(pairs))
    if description and description.strip():
        details["description"] = clip(description)
    return details


def product_item(hit: ProductHit | Product) -> dict[str, Any]:
    return {
        "type": "product",
        "id": str(hit.id),
        "sku": hit.sku,
        "sku_norm": sku_norm(hit.sku),
        "name": hit.name,
        "category": hit.category,
        "price": hit.price,
        "stock": hit.stock,
        **product_details(hit.description, hit.attributes),
        **({"photo": True} if hit.has_photo else {}),
        **({"weak": True} if isinstance(hit, ProductHit) and hit.weak else {}),
    }


@dataclass
class ToolOutcome:
    result: dict[str, Any]
    context: list[dict[str, Any]] = field(default_factory=list)
    human_mode: bool = False
    notes: list[str] = field(default_factory=list)

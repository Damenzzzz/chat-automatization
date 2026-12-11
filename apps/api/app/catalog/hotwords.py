import re
from collections import Counter
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Product

WORD = re.compile(r"[^\W\d_]+(?:-[^\W\d_]+)*")
MIN_LENGTH = 3
SAMPLE = 2000
SEPARATOR = ", "
STOP = frozenset(
    {
        "для",
        "или",
        "без",
        "под",
        "над",
        "при",
        "про",
        "все",
        "как",
        "что",
        "это",
        "шт",
        "штук",
        "мен",
        "және",
        "үшін",
        "бар",
        "жоқ",
        "the",
        "and",
        "for",
        "with",
    }
)


def build_hotwords(texts: Iterable[str], max_chars: int) -> str:
    counts: Counter[str] = Counter()
    for text in texts:
        words = {w.lower() for w in WORD.findall(text)}
        counts.update(w for w in words if len(w) >= MIN_LENGTH and w not in STOP)
    picked: list[str] = []
    used = 0
    for word, _ in sorted(counts.items(), key=lambda item: (-item[1], item[0])):
        cost = len(word) + (len(SEPARATOR) if picked else 0)
        if used + cost > max_chars:
            break
        picked.append(word)
        used += cost
    return SEPARATOR.join(picked)


async def catalog_hotwords(session: AsyncSession, max_chars: int) -> str:
    if max_chars <= 0:
        return ""
    rows = await session.execute(
        select(Product.name, Product.category, Product.synonyms)
        .where(Product.is_active)
        .order_by(Product.updated_at.desc())
        .limit(SAMPLE)
    )
    return build_hotwords((" ".join(part for part in row if part) for row in rows), max_chars)

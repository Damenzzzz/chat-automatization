import hashlib
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

RULE_KEYS = ("delivery", "payment", "discounts", "handoff")
RULE_PREFIX = {
    "delivery": "Доставка",
    "payment": "Оплата",
    "discounts": "Скидки",
    "handoff": "Когда звать менеджера",
}
ABOUT_KEY = "about"
ABOUT_PREFIX = "О магазине"
RuleKey = Literal["delivery", "payment", "discounts", "handoff"]
Status = Literal["idle", "reading", "ready", "failed"]
Stage = Literal["queued", "pages", "thinking"]


def _id(*parts: str) -> str:
    return hashlib.sha256("\x1f".join(parts).casefold().encode()).hexdigest()[:12]


class DraftRule(BaseModel):
    key: RuleKey
    text: str

    @classmethod
    def new(cls, key: RuleKey, text: str) -> "DraftRule":
        return cls(key=key, text=text)


class DraftArticle(BaseModel):
    id: str
    kind: str
    title: str
    text: str

    @classmethod
    def new(cls, kind: str, title: str, text: str) -> "DraftArticle":
        return cls(id=_id(title), kind=kind, title=title, text=text)


class DraftProduct(BaseModel):
    id: str
    name: str
    price: int | None = None
    description: str | None = None
    category: str | None = None

    @classmethod
    def new(
        cls, name: str, price: int | None, description: str | None, category: str | None
    ) -> "DraftProduct":
        return cls(id=_id(name), name=name, price=price, description=description, category=category)


class Draft(BaseModel):
    about: str | None = None
    greeting: str | None = None
    rules: list[DraftRule] = Field(default_factory=list)
    articles: list[DraftArticle] = Field(default_factory=list)
    products: list[DraftProduct] = Field(default_factory=list)
    pages: int = 0
    dropped: int = 0

    def add_article(self, article: DraftArticle) -> None:
        if all(a.id != article.id for a in self.articles):
            self.articles.append(article)

    def add_product(self, product: DraftProduct) -> None:
        for index, known in enumerate(self.products):
            if known.id == product.id:
                if known.price is None and product.price is not None:
                    self.products[index] = known.model_copy(update={"price": product.price})
                return
        self.products.append(product)

    def is_empty(self) -> bool:
        return not (self.about or self.greeting or self.rules or self.articles or self.products)


class Progress(BaseModel):
    stage: Stage = "queued"
    pages_read: int = 0
    pages_limit: int = 0


class AssembleOut(BaseModel):
    status: Status = "idle"
    url: str | None = None
    progress: Progress | None = None
    error: str | None = None
    draft: Draft | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None


class AssembleState(AssembleOut):
    run_id: str | None = None

    def public(self) -> AssembleOut:
        return AssembleOut.model_validate(self.model_dump(exclude={"run_id"}))

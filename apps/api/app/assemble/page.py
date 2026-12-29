import json
import re
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Any

SKIP = frozenset({"script", "style", "noscript", "template", "svg", "iframe", "canvas"})
BLOCK = frozenset(
    {
        "p", "div", "br", "li", "ul", "ol", "tr", "td", "th", "table", "section", "article",
        "header", "footer", "nav", "aside", "main", "h1", "h2", "h3", "h4", "h5", "h6",
        "dt", "dd", "address", "blockquote", "form", "label", "option",
    }
)  # fmt: skip
VOID = frozenset(
    {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "wbr"}
)
MAX_JSONLD_CHARS = 200_000
MAX_LINKS = 400
SPACES = re.compile(r"[ \t\r\f\v\xa0\u2007\u202f]+")
LINES = re.compile(r"\n\s*\n+")


@dataclass
class ParsedPage:
    title: str | None = None
    description: str | None = None
    text: str = ""
    links: list[tuple[str, str]] = field(default_factory=list)
    jsonld: list[dict[str, Any]] = field(default_factory=list)


class _Parser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.page = ParsedPage()
        self.parts: list[str] = []
        self.skip = 0
        self.in_title = False
        self.title: list[str] = []
        self.jsonld: list[str] | None = None
        self.link: tuple[str, list[str]] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        values = {k: (v or "") for k, v in attrs}
        if tag == "script" and values.get("type", "").strip().lower() == "application/ld+json":
            self.jsonld = []
        if tag == "title":
            self.in_title = True
        if tag == "meta" and values.get("name", "").lower() == "description":
            self.page.description = values.get("content", "").strip() or None
        if tag in SKIP and tag not in VOID:
            self.skip += 1
        if tag == "a" and values.get("href") and len(self.page.links) < MAX_LINKS:
            self.link = (values["href"], [])
        if tag in BLOCK:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self.jsonld is not None:
            raw = "".join(self.jsonld)
            self.jsonld = None
            if len(raw) <= MAX_JSONLD_CHARS:
                self.page.jsonld.extend(_json_objects(raw))
        if tag == "title":
            self.in_title = False
        if tag in SKIP and self.skip:
            self.skip -= 1
        if tag == "a" and self.link is not None:
            href, words = self.link
            self.page.links.append((href, " ".join("".join(words).split())))
            self.link = None
        if tag in BLOCK:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self.jsonld is not None:
            self.jsonld.append(data)
            return
        if self.in_title:
            self.title.append(data)
            return
        if self.skip:
            return
        self.parts.append(data)
        if self.link is not None:
            self.link[1].append(data)


def _json_objects(raw: str) -> list[dict[str, Any]]:
    try:
        data = json.loads(raw)
    except ValueError:
        return []
    found: list[dict[str, Any]] = []
    stack: list[Any] = [data]
    while stack and len(found) < 500:
        item = stack.pop()
        if isinstance(item, list):
            stack.extend(reversed(item))
        elif isinstance(item, dict):
            graph = item.get("@graph")
            if isinstance(graph, list):
                stack.extend(reversed(graph))
            if "@type" in item:
                found.append(item)
    return found


def clean_text(raw: str) -> str:
    lines = (SPACES.sub(" ", line).strip() for line in raw.split("\n"))
    return LINES.sub("\n\n", "\n".join(line for line in lines if line)).strip()


def parse_html(html: str) -> ParsedPage:
    parser = _Parser()
    try:
        parser.feed(html)
        parser.close()
    except (AssertionError, ValueError):
        pass
    page = parser.page
    page.title = " ".join("".join(parser.title).split()) or None
    page.text = clean_text("".join(parser.parts))
    return page

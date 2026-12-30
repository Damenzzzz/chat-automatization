from collections.abc import Iterable, Iterator
from typing import Any

from fastapi import FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute


def api_routes(app: FastAPI) -> list[APIRoute]:
    def walk(routes: Iterable[Any]) -> Iterator[APIRoute]:
        for route in routes:
            if isinstance(route, APIRoute):
                yield route
            elif router := getattr(route, "original_router", None):
                yield from walk(router.routes)

    return list(walk(app.routes))


def calls(dependant: Dependant) -> set[Any]:
    found: set[Any] = set()
    for inner in dependant.dependencies:
        found |= {inner.call} | calls(inner)
    return found

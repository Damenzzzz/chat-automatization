from pathlib import Path
from typing import Any

import yaml

INFRA = Path(__file__).resolve().parents[3] / "infra"
APP_SERVICES = {"migrate", "api", "worker", "ml", "web"}


def _services() -> dict[str, Any]:
    data = yaml.safe_load((INFRA / "docker-compose.prod.yml").read_text())
    services: dict[str, Any] = data["services"]
    return services


def test_only_caddy_is_published() -> None:
    published = {name for name, svc in _services().items() if svc.get("ports")}
    assert published == {"caddy"}


def test_app_images_are_built_for_production() -> None:
    services = _services()
    for name in APP_SERVICES:
        svc = services[name]
        assert svc["build"]["target"] in {"prod", "runner"}, name
        mounts = [str(v) for v in svc.get("volumes", [])]
        assert not any(m.startswith("../apps") for m in mounts), f"{name}: код с хоста"
        command = " ".join(svc.get("command", []))
        assert "--reload" not in command and "--watch" not in command, name


def test_services_restart_and_run_in_prod_mode() -> None:
    services = _services()
    for name, svc in services.items():
        if name != "migrate":
            assert svc.get("restart") == "unless-stopped", name
    for name in ("api", "worker", "migrate"):
        assert services[name]["environment"]["ENV"] == "prod"


def test_dockerfiles_drop_root_in_prod() -> None:
    for app in ("api", "ml"):
        text = (INFRA.parent / "apps" / app / "Dockerfile").read_text()
        prod = text[text.index("AS prod") :]
        assert "USER app" in prod and "--no-dev" in text, app


def test_example_lists_every_required_variable() -> None:
    text = (INFRA / "docker-compose.prod.yml").read_text()
    required = {part.split(":?")[0] for part in text.split("${")[1:] if ":?" in part.split("}")[0]}
    example = (INFRA / "prod.env.example").read_text()
    missing = {name for name in required if f"\n{name}=" not in example}
    assert missing == set()


def test_database_is_backed_up_off_the_server() -> None:
    backup = _services()["backup"]
    assert backup["build"] == "./backup"
    assert backup["environment"]["BACKUP_S3_ENDPOINT_URL"].startswith("${BACKUP_S3_ENDPOINT_URL:?")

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


def test_small_server_limits_are_overridable() -> None:
    services = _services()
    example = (INFRA / "prod.env.example").read_text()
    for name, service in services.items():
        assert service["mem_limit"].startswith("${" + name.upper() + "_MEM_LIMIT:-")
        assert f"\n{name.upper()}_MEM_LIMIT=" in example
    assert services["api"]["environment"]["WEB_CONCURRENCY"] == "${API_WORKERS:-1}"
    assert services["web"]["environment"]["NODE_OPTIONS"].startswith("${NODE_OPTIONS:-")
    ml = services["ml"]
    assert ml["build"]["args"]["ML_INSTALL_TORCH"] == "${ML_INSTALL_TORCH:-0}"
    assert ml["environment"]["ML_EMBEDDER"] == "${ML_EMBEDDER:-bge-m3-onnx}"
    assert ml["environment"]["ML_RERANKER"] == "${ML_RERANKER:-bge-m3-onnx}"
    assert ml["environment"]["ML_ONNX_CPU_MEM_ARENA"] == "${ML_ONNX_CPU_MEM_ARENA:-true}"


def test_data_services_have_bounded_memory() -> None:
    services = _services()
    redis = services["redis"]
    assert '--maxmemory "$$REDIS_MAXMEMORY" --maxmemory-policy noeviction' in redis["command"][-1]
    assert "--appendonly yes" in redis["command"][-1]
    assert redis["environment"]["REDIS_MAXMEMORY"] == "${REDIS_MAXMEMORY:-128mb}"
    postgres = services["postgres"]["command"]
    for name in (
        "shared_buffers",
        "effective_cache_size",
        "work_mem",
        "max_connections",
        "random_page_cost",
    ):
        assert any(arg.startswith(name + "=${POSTGRES_" + name.upper() + ":-") for arg in postgres)

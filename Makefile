SHELL := /bin/bash
.DEFAULT_GOAL := help

ENV_FILES := --env-file .env.example $(if $(wildcard .env),--env-file .env)
COMPOSE := docker compose -f infra/docker-compose.yml $(ENV_FILES)
PROD := docker compose -f infra/docker-compose.prod.yml --env-file .env.prod

API := cd apps/api &&
ML := cd apps/ml &&
WEB := cd apps/web &&
LANDING_PY := uv run --no-project --python 3.13 --with pytest --with ruff

.PHONY: help up up-fast down logs ps migrate seed admin eval eval-dialogs test lint fmt install api-types backup landing-test landing-build landing-deploy prod-config prod-up prod-logs

help: ## Список команд
	@grep -E '^[a-z-]+:.*?## ' $(MAKEFILE_LIST) | awk -F':.*?## ' '{printf "  \033[36m%-10s\033[0m %s\n", $$1, $$2}'

install: ## Поставить зависимости локально (uv, npm) и pre-commit хуки
	$(API) uv sync
	$(ML) uv sync
	$(WEB) npm ci
	uvx pre-commit install

up: ## Поднять все сервисы и дождаться healthcheck
	$(COMPOSE) up -d --build --wait --renew-anon-volumes

up-fast: ## Поднять сервисы с собранным кабинетом: быстрее, но правки видны после повтора команды
	$(COMPOSE) -f infra/docker-compose.fast.yml up -d --build --wait --renew-anon-volumes

down: ## Остановить сервисы (данные в volumes сохраняются)
	$(COMPOSE) down

logs: ## Логи всех сервисов
	$(COMPOSE) logs -f --tail=100

ps: ## Статус сервисов
	$(COMPOSE) ps

migrate: ## Применить миграции Alembic (нужен make up)
	$(COMPOSE) exec api alembic upgrade head

seed: ## Демо-магазин «Цветы Пион» (нужен make migrate)
	$(COMPOSE) exec api python -m app.seed

admin: ## Админ Satushy: make admin ARGS="--email you@satushy.kz"
	$(COMPOSE) exec api python -m app.cli create-admin $(ARGS)

EVAL_MODELS ?= qwen3 bge-m3

eval: ## Качество поиска по моделям EVAL_MODELS → apps/api/eval/results
	@for m in $(EVAL_MODELS); do \
		ML_EMBEDDER=$$m ML_RERANKER=$$m $(COMPOSE) up -d --wait ml && \
		$(COMPOSE) exec -T api python -m scripts.eval_search --label $$m || exit 1; \
	done
	$(COMPOSE) up -d --wait ml

eval-dialogs: ## Диалоговый замер бота: шесть сфер, настоящая модель → apps/api/eval/results/dialogs
	$(COMPOSE) exec -T api python -m scripts.eval_dialogs $(ARGS)

test: ## Тесты api (нужен make up — postgres), ml и web
	$(API) uv run pytest
	$(ML) uv run pytest
	$(WEB) npm test

api-types: ## Типы клиента из OpenAPI работающего api
	$(WEB) npm run api:types

lint: ## ruff, mypy, eslint, prettier, tsc
	$(API) uv run ruff check . && uv run ruff format --check . && uv run mypy
	$(ML) uv run ruff check . && uv run ruff format --check . && uv run mypy
	$(WEB) npm run lint && npm run format:check && npm run typecheck

fmt: ## Автоформат и автоисправления
	$(API) uv run ruff format . && uv run ruff check --fix .
	$(ML) uv run ruff format . && uv run ruff check --fix .
	$(WEB) npm run format

backup: ## Дамп базы в backups/ (нужен make up); восстановление — pg_restore
	@mkdir -p backups
	$(COMPOSE) exec -T postgres sh -c 'pg_dump -Fc -U "$$POSTGRES_USER" "$$POSTGRES_DB"' > backups/satushy-$$(date +%Y%m%d-%H%M%S).dump
	@ls -lh backups | tail -1

prod-config: ## Проверить compose сервера с .env.prod (образец — infra/prod.env.example)
	$(PROD) config -q

prod-up: prod-config ## Сервер: собрать образы, миграции, поднять и дождаться healthcheck
	$(PROD) up -d --build --wait

prod-logs: ## Логи сервера
	$(PROD) logs -f --tail=200

landing-test: landing-build ## Тесты лендинга (собранный сайт и функция заявок), сервисы не нужны
	node --test apps/landing/tests/site.test.mjs
	cd apps/landing && $(LANDING_PY) sh -c 'ruff check lambda && ruff format --check lambda && pytest lambda -q'

landing-build: ## Собрать статический лендинг в apps/web/out (без кабинета и API)
	$(WEB) LANDING_ONLY=1 NEXT_TELEMETRY_DISABLED=1 npx next build

landing-deploy: landing-test ## Развернуть лендинг в AWS; первый раз: make landing-deploy LEADS_EMAIL=you@example.com
	LEADS_EMAIL=$(LEADS_EMAIL) infra/landing/deploy.sh

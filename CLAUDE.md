# Satushy — памятка для разработки

**Продукт.** SaaS для магазинов Казахстана: AI-консультант знает весь каталог магазина и отвечает покупателям в WhatsApp, Instagram, Telegram и на сайте (ru, kk и их смесь). Магазин сам за день подключает бота через мастер настройки; ответы списываются с предоплаченного баланса. Полная спецификация — [SPEC.md](SPEC.md).

## Карта папок

```
apps/api/        FastAPI: кабинет, вебхуки каналов, ARQ-воркер (app/worker.py)
  app/core/      настройки (pydantic-settings), логирование (structlog)
  app/db/        async-движок SQLAlchemy 2, Base
  app/models/    ORM-модели (импортировать в __init__ для Alembic)
  app/llm/       ЕДИНСТВЕННОЕ место вызова LLM
  app/channels/  шлюз каналов: адаптеры, очередь, склейка
  app/billing/   цены, журнал, счёт PDF, уведомления о балансе
  app/analytics/ периоды, метрики, группировка неотвеченных
  app/automations/ сервисы рядом с ботом: сводка, остатки, напоминания
  app/chains/    цепочки «когда случилось — сделай» между разделами
  app/assemble/  бот по сайту: чтение страниц, черновик, применение
  migrations/    Alembic (async)
apps/ml/         FastAPI для локальных моделей: эмбеддинги, реранкер, whisper
apps/web/        Next.js (App Router, TS, Tailwind 4): кабинет магазина
infra/           docker-compose.yml для разработки
docs/adr/        архитектурные решения (ADR)
docs/design-tokens.md
```

## Запуск и проверка

```bash
cp .env.example .env    # затем вписать GEMINI_API_KEY и т. п.
make install            # uv sync, npm ci, pre-commit install
make up                 # все сервисы, ждёт healthcheck
make up-fast            # то же, но кабинет собран как на сервере: открывается быстрее, правки кода не подхватывает
make migrate            # alembic upgrade head внутри контейнера api
make seed               # демо-магазин «Цветы Пион»: 30 товаров и база знаний
make admin ARGS="--email you@satushy.kz"   # админ Satushy
make eval               # качество поиска: Qwen3 против BGE-M3
make eval-dialogs       # диалоги бота на настоящей модели: верные ответы, ложные передачи, цена реплики
make test               # pytest api + ml, vitest web; тесты api пересоздают базу satushy_test в docker-postgres
make lint               # ruff, mypy, eslint, prettier, tsc
make api-types          # типы клиента из OpenAPI работающего api
make fmt                # автоформат
make backup             # дамп базы в backups/ (нужен make up)
make down
make prod-up            # сервер: infra/docker-compose.prod.yml, переменные .env.prod (образец infra/prod.env.example)
```

Сервер ([ADR 0016](docs/adr/0016-production-and-data.md)): образы api и ml с целями `dev` (dev-compose) и `prod` (без dev-пакетов, не root); наружу только Caddy с TLS, из api открыты `/webhooks`, `/widget`, `/health`; бэкап базы — служба `backup` (`infra/backup`) в S3 вне сервера; ошибки — Sentry при `SENTRY_DSN` (`app/core/monitoring.py`, данные покупателей вырезаются). Открытые порты сервера проверяет `test_prod_compose.py`.

Порты на хосте: api **8100**, ml 8001, web 3000, postgres **5433**, redis 6379, minio 9000/9001. Переопределяются через `*_PORT` в `.env`. Все привязаны к `127.0.0.1`: сервис не публикуется, наружу выложен только лендинг. Привязку не снимать (тест `test_local_only.py`).

## Правила

- **Мультиарендность:** у каждой таблицы есть `tenant_id` и политика RLS `tenant_isolation` (у `tenants` — по `id`). Без исключений.
- **Роли БД:** приложение ходит под `DATABASE_URL` (роль без BYPASSRLS), миграции — под `DATABASE_OWNER_URL`. Запросы к данным магазина — только внутри `tenant_session(tenant_id)` из `app/db/session.py`. Новая таблица в миграции = RLS-политика + явный GRANT роли приложения.
- **ledger** (и `audit_log`) — только вставка: роли приложения выданы лишь SELECT и INSERT, у ledger UPDATE и DELETE запрещены триггером.
- **Цена и остаток** берутся только из БД (колонки `products.price`, `products.stock`) — никогда из эмбеддингов, контекста или «из головы» модели. Ответ с ценой, которой нет в каталоге, не отправляется.
- **LLM** вызывается только через модуль `apps/api/app/llm`. Прямые импорты SDK Gemini в другом месте запрещены.
- **Логи и ошибки:** движок SQLAlchemy — с `hide_parameters=True` (`make_engine`), новый движок создавать только через него. В Sentry не включать тела запросов, локальные переменные и данные SQL.
- **Секреты** только из переменных окружения (`app/core/config.py`). Никаких ключей в коде, тестах и коммитах.
- **Деньги:** суммы в тенге — целые числа (`int`, `BIGINT`); себестоимость в USD — `Decimal` (`NUMERIC`). Float для денег не использовать.

## Памятки по областям

Подробности по областям лежат рядом с кодом в файлах `CLAUDE.md`. Claude Code подгружает такой файл сам, когда читает что-то из его папки. Другим агентам и людям: перед работой в области открой её памятку. Новое правило области писать в её файл, сюда — только то, что касается всего репозитория.

| Область | Памятка |
| --- | --- |
| Вход, роли, вызов LLM, демо-режим | [apps/api/CLAUDE.md](apps/api/CLAUDE.md) |
| Бот: граф, проверка ответа, песочница | [apps/api/app/agent/CLAUDE.md](apps/api/app/agent/CLAUDE.md) |
| Каналы: Telegram, WhatsApp, виджет, очередь, голос | [apps/api/app/channels/CLAUDE.md](apps/api/app/channels/CLAUDE.md) |
| Поиск по товарам и базе знаний | [apps/api/app/search/CLAUDE.md](apps/api/app/search/CLAUDE.md) |
| Импорт каталога и эмбеддинги | [apps/api/app/catalog/CLAUDE.md](apps/api/app/catalog/CLAUDE.md) |
| Бот по сайту магазина: чтение, черновик, применение | [apps/api/app/assemble/CLAUDE.md](apps/api/app/assemble/CLAUDE.md) |
| Биллинг и лимиты | [apps/api/app/billing/CLAUDE.md](apps/api/app/billing/CLAUDE.md) |
| Аналитика | [apps/api/app/analytics/CLAUDE.md](apps/api/app/analytics/CLAUDE.md) |
| Автоматизации и заявки | [apps/api/app/automations/CLAUDE.md](apps/api/app/automations/CLAUDE.md) |
| Цепочки: события и связи между разделами | [apps/api/app/chains/CLAUDE.md](apps/api/app/chains/CLAUDE.md) |
| Закупки: госзакупки, лоты, разбор | [apps/api/app/tenders/CLAUDE.md](apps/api/app/tenders/CLAUDE.md) |
| Запись на услуги: мастера, окна, правила | [apps/api/app/booking/CLAUDE.md](apps/api/app/booking/CLAUDE.md) |
| Рассылки: аудитория, отправка, отказ | [apps/api/app/marketing/CLAUDE.md](apps/api/app/marketing/CLAUDE.md) |
| Посты: план, карточки, публикация | [apps/api/app/posts/CLAUDE.md](apps/api/app/posts/CLAUDE.md) |
| ML-сервис: эмбеддинги, реранкер, whisper | [apps/ml/CLAUDE.md](apps/ml/CLAUDE.md) |
| Кабинет и лендинг | [apps/web/CLAUDE.md](apps/web/CLAUDE.md) |

## Модели

| Задача | Модель | Где |
| --- | --- | --- |
| Понимание запроса (язык, намерение, слоты) | `gemini-3.1-flash-lite` | Gemini API |
| Ответ по умолчанию | `gemini-3.5-flash-lite` | Gemini API |
| Сложный диалог | `gemini-3.6-flash` | Gemini API |
| Эмбеддинги | BGE-M3 (запасной — Qwen3-Embedding-0.6B) | локально, apps/ml |
| Реранкер | bge-reranker-v2-m3 (запасной — Qwen3-Reranker-0.6B) | локально, apps/ml |
| Голос → текст | faster-whisper large-v3-turbo, для kk — `KK_ASR_MODEL` | локально, apps/ml |

Ключ Gemini — ключ Vertex AI: клиент создаётся с `vertexai=True` (`GEMINI_USE_VERTEXAI=true`).

## Процесс

- Каждый шаг заканчивается зелёными `make lint` и `make test` и коммитом.
- Каждый шаг — 5–10 атомарных коммитов; код и его тесты в одном коммите.
- Сообщение коммита — короткий текст на русском, 4–5 слов, без префиксов `feat:`/`docs:`/`chore:`. Планы коммитов в промптах с такими префиксами — переводить в этот формат.
- **НИКОГДА НЕ КООАВТОРИСЬ С КЛОДОМ:** никаких `Co-Authored-By` и упоминаний AI в коммитах и PR.
- Комментарии в коде — по минимуму.
- Не пушить без просьбы.
- Значимые решения — новый файл в `docs/adr/`.

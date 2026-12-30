# API (apps/api)

## Вход и роли

- Вход по коду: `POST /auth/request-code` → `POST /auth/verify` (новый номер/почта + `signup` создаёт магазин и владельца). В dev код пишется в лог api (`auth.code`), почта — через SMTP из env, SMS нет.
- Access JWT (15 мин) и refresh (30 дней, ротация, хранится хешем в Redis) — httpOnly cookie. `POST /auth/refresh`, `POST /auth/logout`.
- В эндпоинтах: `CurrentUser`, `require_role(...)`, `TenantDb` из `app/auth/deps.py`. `TenantDb` уже выставил `app.tenant_id` — отдельно `tenant_session` в роутерах не нужен.
- Поиск пользователя до входа — только через SQL-функцию `auth_find_user` (SECURITY DEFINER), RLS не обходить иначе.
- `ENV` обязателен (`dev` | `test` | `prod`); при `prod` сервис не стартует с `JWT_SECRET` из `.env.example`. `/docs` в проде выключен, готовность — `GET /ready`. Решения — [ADR 0009](../../docs/adr/0009-safe-defaults.md).
- Выход отзывает access-токен (`jti` в `auth:revoked:*`), `tenants.status = suspended` → 403 `shop_suspended` и молчащий бот (`PUT /admin/tenants/{id}/status`). Кука `satushy_session` — только признак сессии для `apps/web/src/proxy.ts`. Решения — [ADR 0011](../../docs/adr/0011-sessions-and-housekeeping.md).
- Изменяющая ручка без `TenantDb` обязана подключить `Depends(audit_impersonation)`, иначе действие админа от имени владельца не попадёт в журнал (проверяет `test_every_changing_route_is_audited`).
- Тело запроса ограничено 2 МБ (`app/core/body_limit.py`). Новую ручку с файлом добавлять в `UPLOAD_PATHS`.
- IP клиента для лимитов — только `client_ip` из `app/core/net.py`, лимиты — `limit` из `app/core/ratelimit.py`. `X-Forwarded-For` напрямую не читать.
- Админ Satushy живёт во внутреннем магазине `SATUSHY_TENANT_ID` (`app/cli.py`). `POST /admin/impersonate/{tenant_id}` → права владельца клиента; старт, стоп и каждый не-GET запрос пишутся в `audit_log` с `actor_id`.
- Список магазинов для админа — `GET /admin/tenants?q=&limit=&offset=` через SQL-функцию `admin_list_tenants` (SECURITY DEFINER; отдаёт строки только в сессии внутреннего магазина Satushy). Сводка, магазины с проблемами, журнал и размер базы — `GET /admin/summary|attention|audit|system` (`app/admin/`) через такие же функции `admin_*` (миграция 0027, [ADR 0023](../../docs/adr/0023-admin-summary.md)). Другого обхода RLS для админки не добавлять ([ADR 0019](../../docs/adr/0019-admin-console.md)). Живость воркера — ключ `arq:queue:health-check`, его обновляет `health_check_interval = 30`. Новый ключ в `audit_log.details` виден админу только после добавления в `SAFE_AUDIT_DETAIL_KEYS`.

## LLM

- Только через `app.llm`: `get_llm()` → `LLM.generate(model, messages, tools=None, response_schema=None)` → текст, `tool_calls`, `parsed`, `usage`. Без `GEMINI_API_KEY` `get_llm()` возвращает `None` — код обязан работать и без модели.
- Имена моделей — из настроек (`LLM_MODEL_ROUTER/REPLY/COMPLEX`), не строками в коде. Цены — `app/llm/pricing.py`, стоимость — `cost_usd(model, usage)` (Decimal).
- Уровень размышлений — параметр `thinking` у `LLM.generate`, значения из `LLM_THINKING_ROUTER/REPLY/COMPLEX` (пусто — уровень модели). На 400 `GeminiLLM` один раз повторяет вызов без уровня и после удачи больше не шлёт его этой модели до перезапуска. Токены размышлений — `Usage.thought_tokens` ([ADR 0018](../../docs/adr/0018-llm-token-economy.md)).
- Ретраи на 429/5xx/таймаут встроены в `GeminiLLM`. Один ход бота ждёт модель не дольше `LLM_TURN_BUDGET` секунд (60, `llm_deadline` в `Agent.run`): дальше вызовы сразу дают `LLMError`, и ход уходит в запасной ответ. Без бюджета зависший Gemini держал ход около 12 × `LLM_TIMEOUT` (тест `test_turn_deadline.py`). В тестах — `app.llm.fake.FakeLLM` со сценарием; фикстура `app` по умолчанию отключает LLM.

## Демо-режим

Решения — [ADR 0008](../../docs/adr/0008-demo-mode.md). `DEMO_ENABLED=true` (так в `.env.example`).

- `POST /demo/login` — вход владельцем «Цветы Пион»; `ensure_demo_shop` досеивает каталог, историю (`app/demo/activity.py`, покупатели `demo:*`, пересоздаётся старше 2 дней) и баланс. `make seed` делает то же.
- `POST /demo/chat {message, session_id}` — публичный чат лендинга, граф песочницы, 12 в минуту и 60 в час на IP, `DEMO_CHAT_DAILY_LIMIT` в сутки на всех, в ответе `cards` с ценой из БД.
- Демо-сессия только читает: не-GET запросы отклоняются с `demo_read_only`, кроме списка `DEMO_WRITABLE` в `app/auth/deps.py` (песочница, перехват, ответ, черновик, поля заявки, проверка автоматизации без отправки). Новую изменяющую ручку, нужную в демо, добавлять в этот список.
- Демо-магазин только читается и при выключенном `DEMO_ENABLED`. Контакты в заявках из чата демо скрывает `hide_contacts` (`app/leads.py`): заявки видят все гости.
- `POST /auth/request-code` при демо и `ENV != prod` возвращает `demo_code`, форма входа показывает его и подставляет. `GET /me` → `demo`.
- Состояние бота: `GET /bot-state` (`app/routers/bot_state.py`, owner и manager) — отвечает ли бот и что собрано: каналы, баланс, товары, знания, характер, автопроверка, цепочки. Новая общая причина молчания бота добавляется в `bot_status`. Последний отчёт автопроверки лежит в Redis 30 дней (`app/agent/checks.py`), `GET /sandbox/autotest`.

## Картинки

- Загруженную картинку открывать только через `app/core/images.py` (`open_image`, `to_jpeg`): там проверка настоящего типа, предел пикселей и удаление EXIF. Фото покупателей — `app/photos.py`, срок хранения `PHOTO_KEEP_DAYS`, чистит `housekeeping`. В модель картинка идёт через `Message.images`.

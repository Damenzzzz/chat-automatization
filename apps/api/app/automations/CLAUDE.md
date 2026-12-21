# Автоматизации и управление заявками

Решения — [ADR 0013](../../../../docs/adr/0013-automations.md).

- `app/automations`: `Service` (`base.py`) с настройками pydantic и методами `due`, `preview`, `run`; реестр — `registry.py`; запуск — `runner.execute(tenant_id, kind, trigger, deps)`. Сервисы: `digest`, `stock`, `followup`, `lead_reminders` (включён по умолчанию, остальные выключены).
- API: `GET /automations`, `PUT /automations/{kind}` (owner), `POST /automations/{kind}/preview`, `POST /automations/{kind}/run` (owner, 6 в час), `GET /automations/{kind}/runs`, `GET /followups`, `POST /followups/{id}/send|reject`.
- `preview` не пишет в базу и ничего не отправляет. Новый сервис обязан соблюдать это: в демо-магазине разрешён только `preview`.
- Межарендный список — SQL-функция `due_automations()`; сам сервис работает внутри `tenant_session`. Пустой запуск по расписанию в `automation_runs` не пишется.
- Сообщение покупателю из `followup` — только через `deliver` (`followup.py`): он проверяет окно 23 часа, режим диалога и ответ покупателя. Текст покупателя в сводки, историю запусков и логи не попадает.
- Отправка идёт раньше фиксации транзакции, поэтому повтор отсекает Redis: отметка `followup-sent:*` перед отправкой покупателю, `cooldown` у сервиса после отправки по расписанию, блокировка запуска с токеном. Новый сервис, который что-то отправляет, обязан задать `cooldown` или свою отметку.
- Тесты делят базу, а `due_automations()` видит все магазины: в тестах запускать сервис для своего магазина (`_tick` в `tests/test_automations.py`), а не `run_due`.
- Категории бизнеса — `app/niches.py`: `GET /niches` (без входа), `POST /bot-profile/preset {niche}`. В заготовке нет фактов о магазине; `delivery`, `payment`, `discounts` при применении сохраняются.
- Заявка: `assignee_id`, `cancel_reason` (только у `cancelled`), `remind_at`, `note`; диалог: `assignee_id`; покупатель: `tags`. `PATCH /leads/{id}` меняет только переданные поля, `POST /leads/bulk`, `GET /leads/export` (CSV, owner; ячейки-формулы экранируются `csv_cell`).
- Ответственным может быть только активный сотрудник своего магазина (`ensure_member`). Админ под чужим магазином в ответственные не попадает (`own_user`).
- База покупателей — `app/routers/customers.py`; правка покупателя (имя, телефон, заметка, метки) одна на две ручки — `apply_customer_patch` в `app/customers.py` (`PATCH /conversations/{id}/customer` и `PATCH /customers/{id}`). Список считает агрегаты одним запросом и не показывает диалоги песочницы; текст сообщений карточка не отдаёт.

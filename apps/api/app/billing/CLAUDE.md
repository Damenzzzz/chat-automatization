# Биллинг и лимиты

Правила и причины — [ADR 0006](../../../../docs/adr/0006-billing-rules.md).

- Цена ответа: `ceil(cost_usd × k × курс)`, минимум 1 ₸ (`app/billing/pricing.py`, только `Decimal`). Настройки: `GET/PUT /admin/pricing`, `PUT /admin/tenants/{id}/pricing`; без них k = 3 и `PRICING_KZT_PER_USD`.
- Баланс — только сумма `ledger` (`get_balance`). Списание — `charge_reply` в узле `meter`, под блокировкой; не больше остатка, в минус не уходит. Без списания: песочница, шаблон без LLM, недоставленный ответ.
- Узел `gate` (после `guard_in`, в песочнице пропускается): баланс ниже средней цены ответа → `no_balance`; 30 ответов бота покупателю за час (`BOT_REPLIES_PER_HOUR`) → `rate_limit`. Оба случая: шаблон без LLM, `mode = human`, `conversations.paused_reason`. Пополнение возвращает боту только `no_balance`.
- Пополнение: `GET /billing/invoice?amount_kzt=` (PDF, реквизиты `BILLING_SELLER_*`, без них 503) → `POST /admin/tenants/{id}/topup {invoice_no}` или `{amount_kzt, provider}`. Повторная оплата счёта — 409.
- Уведомления: 20%, 5% и 0 от последнего пополнения → `notifications` (`GET /notifications`) и Telegram владельца (ARQ `notify_owner`), привязка — `POST /me/telegram/link`.
- `GET /balance`: баланс, расход и число ответов за 7 дней, прогноз в днях.
- Новый тест с ответом бота на канале требует денег: `make_conversation` и `make_shop` пополняют магазин (`funds=0` — без денег).
- Шрифт счёта — подмножество DejaVu в `app/billing/fonts` (кириллица, казахские буквы, ₸).
- История операций: `GET /billing/ledger?limit=&before=` (владелец; дата, тип, сумма, номер счёта — без модели и себестоимости) и `GET /admin/tenants/{id}/ledger` (плюс способ оплаты и комментарий). Общий запрос — `ledger_page_query`, курсор `next_before` по `(created_at, id)` ([ADR 0019](../../../../docs/adr/0019-admin-console.md)).
- Расход и маржа магазина для админа: `GET /admin/tenants/{id}/usage?days=` → `collect_usage` + `summarize_usage` (`app/billing/usage.py`). Выручка — списания из `ledger`, себестоимость — `messages.cost_usd` × текущий курс, округление вверх; дни — по `tenants.timezone`, иначе `ANALYTICS_TIMEZONE` (`shop_timezone`). Владельцу себестоимость и маржу не отдавать.

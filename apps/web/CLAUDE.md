# Веб (apps/web)

## Кабинет

Смысл оформления и токены — [docs/design-tokens.md](../../docs/design-tokens.md). Решения — [ADR 0007](../../docs/adr/0007-cabinet-api-access.md).

- Страницы: `/` (лендинг с живым чатом демо-бота, `components/landing`), `/login`, `/signup`, `/setup?step=1..5`, `/overview` (экран «Сегодня»: очередь `components/overview/queue.tsx`, деньги и воронка), `/dialogs?id=&filter=`, `/leads`, `/products`, `/knowledge` (база знаний, `components/knowledge`), `/bot`, `/services` (`components/services`), `/channels`, `/balance` (история операций — `components/billing/ledger-history.tsx`), `/settings`, `/admin` (только роль `admin`: магазины, пополнение, блокировка, вход от имени владельца, расход и маржа за 30 дней — `admin/tenant-usage.tsx`; `isAdmin` из `useSession()`). `page.tsx` — серверный (metadata), `view.tsx` — клиентский.
- Оформление: небо `sky` — действие и бот, солнце `sun` — «нужен человек», `ink` — текст и меню; разделы — белые `panel` на `canvas`; заголовки Geologica, текст Golos Text. Белый текст на `sky` не ставить.
- `useSession()` отдаёт `me`/`shop` только после гидратации, иначе серверная и клиентская разметка расходятся.
- Prettier сортирует классы по `globals.css`: новую утилиту коммитить вместе с файлами, которые её используют, или раньше них.
- API только через прокси Next: `/api/*` и `/auth/*` (`next.config.ts`, `API_INTERNAL_URL`; при `output: standalone` адрес зашивается при сборке). `/auth` отдельно: refresh-cookie живёт на этом пути.
- Клиент: `api` из `lib/api/client.ts` (openapi-fetch, при 401 один раз обновляет сессию) и `unwrap` + SWR. Ключ SWR — строка с путём: `InboxStream` по SSE сбрасывает всё, что начинается с `/conversations` и `/leads`.
- Новый код ошибки API — текст в `lib/api/errors.ts`. Схема поменялась — `make api-types` и коммит `schema.d.ts`.
- API кабинета: `GET /conversations`, `/conversations/{id}`, `/conversations/stream` (SSE), `POST /conversations/{id}/takeover|release|reply`, `GET/PATCH /leads`, `GET /products`, `PATCH /products/{id}` (owner: `price`, `stock`, `is_active`; `null` — «не указано»; эмбеддинг не трогает, новая загрузка каталога возвращает снятый товар), `GET/PATCH /shop`. Стоимость модели наружу не отдаём: у сообщения только `steps`, без `llm_calls` и `cost_usd`.
- База знаний: `GET/POST /kb`, `PATCH/DELETE /kb/{id}` (`app/routers/kb.py`; owner и manager; новая статья — `source = manual`). Смена заголовка или текста ставит `embedding_stale` и задачу `reindex_embeddings`; пока вектор не посчитан, у статьи `indexing = true` и страница сама обновляется раз в 5 секунд. В демо — только чтение.
- Диалоги: `GET /conversations?q=` (имя, телефон, текст), в `ConversationDetail` — `customer` (история заявок, заметка `PATCH /conversations/{id}/customer`), ответ менеджера сам переводит диалог в режим human, шаблоны ответов — `shop.reply_templates` (настройки). `GET /analytics/overview` отдаёт `spent_kzt`, `found_dialogs`, `leads_done`.
- Оболочка (`components/shell`): пауза бота, счётчики ожидающих и новых заявок, нижняя панель на телефоне, счётчик в заголовке вкладки, палитра ⌘K (`command-palette.tsx`, открыть из кода — `openPalette()`).
- Типы без запущенного api: `app.openapi()` в JSON → `npx openapi-typescript файл.json -o src/lib/api/schema.d.ts`.
- Ответ менеджера кладётся и в чекпоинт бота (`Agent.remember_manager_reply`), иначе после «Вернуть боту» бот его не знает.
- Доступность и телефон: поля — только через `components/ui/field.tsx` (подпись, `aria-describedby` и `aria-invalid` ставятся сами, свой `id` передавать можно); запрос SWR обязан показать `Loading`, `LoadError` с `retry` и пустое состояние с подсказкой; цели нажатия — `min-h-11 sm:min-h-10`, текст в полях на телефоне — `text-base`; после закрытия редактора фокус возвращается на кнопку, которая его открыла.
- Разбор хода в диалоге — `components/dialogs/trace.tsx` (кнопка «Как бот нашёл ответ») и чистая логика `trace-summary.ts`: подписи шагов, статус хода, причины цены. Новый узел графа или поле шага — добавить подпись в `describeStep`; неизвестный шаг показывается нейтрально. В `MessageOut` приходят `steps`, `model`, `latency_ms`, `tokens_in`, `tokens_out`, `cached_tokens`, `model_calls`; `llm_calls`, `cost_usd` и `thought_tokens` в кабинет не отдаются.
- Тесты кабинета: `npm test` (Vitest, Testing Library, jsdom; `vitest.config.mts`, файлы `*.test.ts(x)` рядом с кодом, время в UTC). Сеть не дёргать — `vi.mock("@/lib/api/client")`; проверять поведение и доступность, без снимков. Гоняются в CI и в `make test`.
- Окно подтверждения — `components/ui/modal.tsx` (нативный `dialog`).
- Примитивы — `components/ui`, свои, на нативных `button`, `label`, `select`, `dialog`. Новый шрифт проверять по таблице символов: `ә ғ қ ң ө ұ ү һ і` и ₸.
- Новые страницы в запущенном `next dev` могут отдавать 404 до перезапуска. Новая зависимость в контейнере — `make up` (пересоздаёт анонимный том `node_modules`).

## Лендинг

- Один компонент `apps/web/src/components/landing/landing-page.tsx` на два случая: страница сервиса (`app/page.tsx`) и отдельный сайт команды (`app/page.landing.tsx`, проп `standalone`). Наружу сейчас развёрнут только второй (ADR 0012).
- Сборка отдельного сайта: `LANDING_ONLY=1` → `output: "export"` в `apps/web/out`; маршруты — только файлы `*.landing.tsx`, кабинет и `proxy.ts` в неё не попадают. Код, которому нужен API (демо-вход), в `landing-page.tsx` не импортировать — передавать с `app/page.tsx` пропом.
- В `standalone` чат отвечает записанными репликами (`LiveChat offline`), вместо входа — форма `contact-form.tsx`: `POST /api/lead` → CloudFront → API Gateway → `apps/landing/lambda/handler.py` → файл в S3 и письмо через SNS. Текст заявки и контакты в логи не писать. IP не сохраняется, заявки в S3 удаляются через 30 дней (`LeadsRetentionDays`).
- Проверка: `make landing-test` (собирает сайт, проверяет его и функцию заявок). Выкладка: `make landing-deploy`. Адрес для заявок — только через `LEADS_EMAIL`, в репозиторий не класть.
- Домен `satushy.app`: DNS в Route 53 (серверы имён прописаны в name.com), сертификат ACM в `us-east-1`, `www` → основной домен. Параметры домена стек помнит, повторно передавать не нужно; задаются один раз: `make landing-deploy DOMAIN=… CERT_ARN=… ZONE_ID=…`.

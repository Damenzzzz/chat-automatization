# Бот по сайту (app/assemble)

Решения — [ADR 0035](../../../../docs/adr/0035-bot-from-site.md). Ручки — `routers/assemble.py`: `POST /bot-assemble {url}` → 202, `GET`, `POST /bot-assemble/apply`, `DELETE`. Только владелец, 5 запусков в час и 15 в сутки, в демо закрыто общим `demo_read_only`.

- `fetch.py` — `SiteReader`: robots.txt, главная, sitemap, затем ссылки про доставку, оплату, контакты, о нас, вопросы, возврат, каталог (`TOPICS`, ru, kk, en), не больше двух на тему. Сеть — только через `resolve_target(..., schemes=("http", "https"), ports=(80, 443))` и `pinned_request` из `integrations/transport.py`; коды `webhook_url_*` становятся `site_url_*`. Каждый редирект проверяется заново, чужой хост — `site_other_host`. Лимиты — `Limits`.
- `page.py` — разбор HTML на `html.parser` (lxml и bs4 в проекте нет): видимый текст, ссылки, JSON-LD. `jsonld.py` — товары, контакты, часы и вопросы из JSON-LD без модели; цена только в KZT.
- `extract.py` — вызов модели (`call_llm`, узел `site_assemble`, модель и уровень размышлений ответа), текст сайта между метками `САЙТ`/`КОНЕЦ` со случайным словом. `verify.py` — `Evidence`: что действительно есть на страницах. Правило и статья без дословной цитаты или с телефоном и числом не со страниц отбрасываются (`draft.dropped`), цена не со страницы становится `null`, товар не со страницы выпадает.
- `service.py` — состояние в Redis `bot-assemble:{tenant_id}` (сутки), `run_id` защищает от записи после «Остановить». ARQ-задача `assemble_site` получает только `tenant_id`.
- `apply.py` — профиль через `active_profile`/`new_profile_version`, правила с подписями как в `components/bot/profile-form.tsx`, рассказ — `rules.about`. Статьи — `source = manual`, повтор заголовка пропускается. Товары — `catalog/manual.new_product`, повтор названия (`name_hash`) пропускается.
- Ссылки и текст сайта не писать в логи и аргументы задач. В тестах сеть — `httpx.MockTransport`, DNS — подмена `getaddrinfo` (`tests/assemble_helpers.py`), модель — `FakeLLM`.
- Кабинет — `components/bot/site-import.tsx` (`SiteImport({ onDone })`), сейчас стоит на шаге 1 мастера `/setup`.

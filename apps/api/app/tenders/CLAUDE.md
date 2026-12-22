# Закупки (app/tenders)

Решения — [ADR 0025](../../../../docs/adr/0025-tenders.md).

- `source.py`: протокол `TenderSource`, `GoszakupSource` (httpx, повтор на 429/5xx/таймаут, `MAX_PAGES`, 401/403 → `SourceAccessError`, `errors` GraphQL → `SourceError`). Токен — только `GOSZAKUP_TOKEN`; без него `get_source()` → `None`. Непроверенные по документации константы: `PORTAL_TZ`, `DATE_FORMATS`, `ANNOUNCE_URL`, `OPEN_LOT_STATUS_IDS`.
- `sync.py`: `matches` (сумма, КАТО, минус-слова, срок) и `crawl` → upsert по `(tenant_id, source, external_id)`. Новое поле портала добавлять в `PORTAL_FIELDS`; поля человека (`stage`, цены, `note`, `checklist`, `analysis`) туда не класть.
- `service.py`: автоматизация `tenders` — раз в час, `cooldown`, отметки Redis `tender-new:{id}` и `tender-remind:{id}:{срок}`. Ручной запуск ничего не отправляет.
- `analysis.py`: разбор по кнопке, `TenderAnalysis` — structured output; данные в промпте между метками `ДАННЫЕ`/`КОНЕЦ` со случайным словом. Спецификация — до 30 000 символов.
- Ручки `/tenders` (`app/routers/tenders.py`): лоты и проверка — owner и manager, поиски меняет только owner. Поля портала у лота `goszakup` не меняются (`tender_portal_field`). Похожие товары — `search_products`, цена и остаток из БД.
- Подачу заявки, ЭЦП и пароли портала не трогать.
- На портал уходит нижняя граница `indexDate` (`LOOKBACK`, 60 дней): порядок выдачи не описан, и без неё первые страницы могут занять старые лоты. Обрезанная выдача — запись `tenders.source_truncated` в логе.
- Похожие товары ищутся по названию лота, порог свой — `PRODUCT_MIN_SCORE` в роутере. Регионы на экране — `components/tenders/regions.tsx`, коды из классификатора КАТО на stat.gov.kz.

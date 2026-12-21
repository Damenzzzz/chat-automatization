# Импорт каталога

`POST /catalog/uploads` (xlsx/csv ≤ 20 МБ) или `/catalog/uploads/gsheet` → файл в S3, задача `pending` → `GET /catalog/uploads/{id}/mapping` (эвристика → LLM → сохранённый маппинг источника) → `POST /catalog/uploads/{id}/confirm` → ARQ `ingest_catalog` → `GET /ingest-jobs/{id}`.
Upsert по `(tenant_id, sku_norm)`, без артикула — по `name_hash`. `embedding_stale = true` только при смене статичного текста (`content_hash`: name, description, category, attributes); цена и остаток эмбеддинг не трогают.

Товар вручную — `POST /products` и `PATCH /products/{id}` (`app/routers/products.py`): производные поля считаются теми же функциями `app/catalog/normalize.py`, что и при импорте, после создания и смены текста ставится `reindex_embeddings` (`enqueue_reindex` из `app/core/queue.py`). Следующая загрузка файла обновляет такой товар по артикулу с прежним `id`, а товары, которых в файле нет, не трогает (`test_import_updates_matching_manual_product_and_keeps_others`).

## Эмбеддинги товаров и базы знаний

- В API: `app.mlclient.get_ml_client()`; батчи по 64, ретраи на 429/5xx/сетевые ошибки.
- `reindex_embeddings(tenant_id)` (ARQ) эмбеддит products и kb_chunks с `embedding_stale` или без вектора и снимает флаг, только если строку не меняли во время расчёта (проверка `updated_at`). Ставится после импорта каталога и `make seed`, плюс cron `reindex_all` раз в 10 минут. Текст товара — `app/catalog/embedding_text.py`: без цены и остатка.

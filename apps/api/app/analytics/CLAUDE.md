# Аналитика

- `GET /analytics/overview`, `dialogs_by_day`, `top_queries`, `unanswered` (`date_from`, `date_to`, по умолчанию 7 дней); дни считаются по `ANALYTICS_TIMEZONE`, песочница исключена.
- `top_queries.found` — нашёлся хотя бы один уверенный товар: в `search_log.results` у товара пишется `weak`, только слабые результаты считаются «не найдено». Старые строки без `weak` судятся по `score >= SEARCH_WEAK_SCORE`, строки без оценок — по `result_count`.
- `unanswered` группирует вопросы эмбеддингами с порогом `UNANSWERED_GROUP_THRESHOLD` (ML недоступен → точное совпадение текста, `grouped_by = text`).
- Условие «покупатель спросил, бот не ответил» — `open_questions` (`questions.py`) для страницы, `GET /bot-state` и сводки: песочница и проверка бота туда не попадают.
- `POST /unanswered/{id}/answer {answer, also_resolve}` → кусок `kb_chunks` (`source = unanswered`), ARQ `reindex_embeddings`, вопросы решены.
- `POST /unanswered/{id}/dismiss {also_resolve}` — закрыть вопросы без ответа (спам, «спасибо»): в базу знаний ничего не пишется.
- Оценки чата сайта: `ratings`, `helpful`, `helpful_share` в `GET /analytics/overview`, по `conversations.rated_at`; доля — `null`, пока оценок меньше `MIN_RATINGS` (5).

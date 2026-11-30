#!/bin/sh
# Дамп базы в S3-совместимый бакет вне сервера: раз в BACKUP_INTERVAL_HOURS или один раз (`once`).
# Старые дампы удаляет правило жизненного цикла бакета. Восстановление: pg_restore -d <база> файл.dump
set -eu

: "${BACKUP_S3_BUCKET:?}" "${BACKUP_S3_ENDPOINT_URL:?}" "${PGDATABASE:?}"

run_once() {
  stamp=$(date -u +%Y%m%d-%H%M%S)
  key="postgres/${PGDATABASE}-${stamp}.dump"
  dump=$(mktemp)
  if ! pg_dump -Fc -f "$dump"; then
    rm -f "$dump"
    echo "backup failed: pg_dump" >&2
    return 1
  fi
  if ! aws s3 cp "$dump" "s3://${BACKUP_S3_BUCKET}/${key}" \
    --endpoint-url "$BACKUP_S3_ENDPOINT_URL" --only-show-errors; then
    rm -f "$dump"
    echo "backup failed: upload" >&2
    return 1
  fi
  size=$(wc -c < "$dump" | tr -d ' ')
  rm -f "$dump"
  echo "backup ok ${key} ${size} bytes"
  # Сторож вроде healthchecks.io: не дождался пинга — сам напишет, что бэкапов нет.
  if [ -n "${BACKUP_PING_URL:-}" ]; then
    wget -q -O /dev/null "$BACKUP_PING_URL" || echo "backup ping failed" >&2
  fi
}

if [ "${1:-}" = "once" ]; then
  run_once
  exit
fi

interval=$(( ${BACKUP_INTERVAL_HOURS:-24} * 3600 ))
while true; do
  run_once || true
  sleep "$interval"
done

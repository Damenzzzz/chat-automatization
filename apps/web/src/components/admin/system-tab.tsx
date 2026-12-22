"use client";

import { useEffect, useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { clock, count } from "@/lib/format";

const POLL_MS = 30_000;

type RowState = "ok" | "down" | "unconfigured";

interface SystemRow {
  name: string;
  state: RowState;
  detail: string;
  action?: string;
}

const stateLabels: Record<RowState, string> = {
  ok: "работает",
  down: "не работает",
  unconfigured: "не настроено",
};

const stateStyles: Record<RowState, string> = {
  ok: "bg-sky-soft text-ink",
  down: "bg-alert-soft text-alert",
  unconfigured: "bg-sun-soft text-ink",
};

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "—";
  if (bytes < 1024) return `${bytes} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1).replace(".", ",")} КБ`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1).replace(".", ",")} МБ`;
  return `${(mb / 1024).toFixed(2).replace(".", ",")} ГБ`;
}

function mlDetail(ml: Schemas["MLStatus"]): string {
  const models = [
    ml.embedder
      ? `эмбеддер: ${ml.embedder.backend ?? "—"} (${ml.embedder.loaded ? "загружен" : "не загружен"})`
      : null,
    ml.reranker
      ? `реранкер: ${ml.reranker.backend ?? "—"} (${ml.reranker.loaded ? "загружен" : "не загружен"})`
      : null,
    ml.asr
      ? `голос: ${ml.asr.backend ?? "—"} (${ml.asr.loaded ? "загружен" : "не загружен"})`
      : null,
  ].filter(Boolean);
  return models.length ? `статус ${ml.status} · ${models.join(" · ")}` : `статус ${ml.status}`;
}

function buildRows(data: Schemas["AdminSystemOut"]): SystemRow[] {
  const { postgres, redis, arq, ml, config } = data;
  const rows: SystemRow[] = [
    {
      name: "PostgreSQL",
      state: postgres.ok ? "ok" : "down",
      detail: postgres.ok
        ? `задержка ${postgres.latency_ms ?? 0} мс · размер ${formatBytes(postgres.db_size_bytes)} · миграция ${postgres.migration_version ?? "—"}`
        : "база данных недоступна",
      action: postgres.ok ? undefined : "Проверьте контейнер базы данных и строку DATABASE_URL.",
    },
    {
      name: "Redis",
      state: redis.ok ? "ok" : "down",
      detail: redis.ok
        ? `задержка ${redis.latency_ms ?? 0} мс · память ${formatBytes(redis.used_memory_bytes)}`
        : "Redis недоступен",
      action: redis.ok ? undefined : "Проверьте службу Redis и переменную REDIS_URL.",
    },
    {
      name: "Очередь ARQ",
      state: arq.ok && arq.worker_alive ? "ok" : "down",
      detail: !arq.ok
        ? "очередь недоступна без Redis"
        : `в очереди: ${count(arq.queued ?? 0)}${arq.oldest_age_seconds !== null && arq.oldest_age_seconds !== undefined ? ` · ждёт ${arq.oldest_age_seconds} с` : ""} · ${arq.worker_alive ? "воркер активен" : "воркер не отвечает"}`,
      action: !arq.ok
        ? "Восстановите подключение к Redis."
        : arq.worker_alive
          ? undefined
          : "Запустите или перезапустите ARQ-воркер, иначе фоновые задачи стоят.",
    },
    {
      name: "ML-сервис",
      state: ml.ok ? "ok" : "down",
      detail: mlDetail(ml),
      action: ml.ok
        ? undefined
        : ml.status === "loading"
          ? "Модели загружаются, подождите 1–2 минуты."
          : ml.status === "error"
            ? "Модели не загрузились — проверьте логи контейнера ML."
            : "Проверьте службу ML и адрес ML_URL: поиск и голос временно не работают.",
    },
    {
      name: "Модель Gemini",
      state: config.gemini ? "ok" : "unconfigured",
      detail: config.gemini ? "ключ задан" : "ключ GEMINI_API_KEY не задан",
      action: config.gemini
        ? undefined
        : "Добавьте GEMINI_API_KEY в окружение, иначе бот отвечает только шаблонами.",
    },
    {
      name: "Шифрование ключей",
      state: config.fernet ? "ok" : "unconfigured",
      detail: config.fernet ? "ключ FERNET_KEY задан" : "ключ FERNET_KEY не задан или неверен",
      action: config.fernet
        ? undefined
        : "Укажите корректный FERNET_KEY для сохранения токенов каналов и вебхуков.",
    },
    {
      name: "Почта (SMTP)",
      state: config.smtp ? "ok" : "unconfigured",
      detail: config.smtp ? "сервер SMTP задан" : "SMTP_HOST не указан",
      action: config.smtp
        ? undefined
        : "Укажите SMTP_HOST, чтобы коды входа по почте отправлялись письмами.",
    },
    {
      name: "Sentry",
      state: config.sentry ? "ok" : "unconfigured",
      detail: config.sentry ? "мониторинг включён" : "SENTRY_DSN не указан",
      action: config.sentry
        ? undefined
        : "Задайте SENTRY_DSN, чтобы получать уведомления об ошибках сервера.",
    },
    {
      name: "Хранилище S3",
      state: config.s3 ? "ok" : "unconfigured",
      detail: config.s3 ? "подключение настроено" : "параметры S3 не заполнены",
      action: config.s3
        ? undefined
        : "Задайте S3_ENDPOINT_URL, ключи и S3_BUCKET для загрузки каталогов.",
    },
  ];
  return rows;
}

export function SystemTab() {
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );

  useEffect(() => {
    function onVisibility() {
      setVisible(document.visibilityState !== "hidden");
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const { data, error, isLoading, isValidating, mutate } = useSWR(
    "/admin/system",
    () => unwrap(api.GET("/admin/system")),
    { refreshInterval: visible ? POLL_MS : 0 },
  );

  const rows = data ? buildRows(data) : [];

  return (
    <Section
      title="Состояние сервисов"
      description="Обновляется раз в 30 секунд, пока вкладка открыта."
      actions={
        <div className="flex flex-wrap items-center gap-3">
          {data && (
            <span className="text-xs text-steel tnum">
              Проверено в {clock(new Date(data.checked_at_ms).toISOString())}
            </span>
          )}
          <Button variant="secondary" loading={isValidating} onClick={() => void mutate()}>
            Обновить
          </Button>
        </div>
      }
    >
      {isLoading && <Loading label="Проверяем сервисы" />}
      {error && <LoadError error={error} retry={() => void mutate()} />}
      {data && (
        <ul className="divide-y divide-line">
          {rows.map((row) => (
            <li
              key={row.name}
              className="flex flex-wrap items-start justify-between gap-3 py-3.5 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink">{row.name}</p>
                <p className="mt-0.5 text-sm wrap-anywhere text-steel tnum">{row.detail}</p>
                {row.action && <p className="mt-1 text-xs wrap-anywhere text-ink">{row.action}</p>}
              </div>
              <Chip className={stateStyles[row.state]}>{stateLabels[row.state]}</Chip>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

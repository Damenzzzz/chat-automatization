"use client";

import { RefreshCw, Sheet } from "lucide-react";
import { useEffect, useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { FormError } from "@/components/ui/page";
import { Switch } from "@/components/ui/switch";
import { api, type Schemas } from "@/lib/api/client";
import { apiMessage, unwrap } from "@/lib/api/errors";
import { count, plural, waitedFor } from "@/lib/format";

type SheetState = Schemas["SheetOut"];

const POLL = 2000;
const GIVE_UP = 90_000;

const SYNC_ERRORS: Record<string, string> = {
  sheet_not_public:
    "Таблица больше не открывается по ссылке. Верните доступ «Все, у кого есть ссылка».",
  sheet_columns_changed:
    "В таблице переименовали или удалили колонку. Загрузите её заново и проверьте колонки.",
  sheet_download_failed: "Google не ответил. Попробуем ещё раз через полчаса.",
  sheet_import_failed: "Не получилось прочитать товары. Проверьте, что в таблице есть строки.",
};

export function checkedText(sheet: SheetState, now = Date.now()): string {
  if (!sheet.checked_at) return sheet.auto_sync ? "Скоро проверим" : "Обновляется только вручную";
  const ago = waitedFor(sheet.checked_at, now);
  return ago === "только что" ? "Проверили только что" : `Проверили ${ago} назад`;
}

export function pendingText(sheet: SheetState): string {
  const rest = sheet.pending - sheet.pending_names.length;
  const names = sheet.pending_names.map((name) => `«${name}»`).join(", ");
  return `${names}${rest > 0 ? ` и ещё ${count(rest)}` : ""}`;
}

function goods(value: number): string {
  return `${count(value)} ${plural(value, "товар", "товара", "товаров")}`;
}

/** Google Таблицы, из которых магазин держит каталог. */
export function SheetSync({ onChanged }: { onChanged: () => void }) {
  const [waiting, setWaiting] = useState<{ id: string; before: string | null } | null>(null);
  const { data, mutate } = useSWR("/catalog/sheets", () => unwrap(api.GET("/catalog/sheets")), {
    refreshInterval: waiting ? POLL : 0,
    onSuccess: (sheets) => {
      const sheet = waiting && sheets.find((item) => item.id === waiting.id);
      if (!sheet || sheet.checked_at === waiting.before) return;
      setWaiting(null);
      onChanged();
    },
  });

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setWaiting(null), GIVE_UP);
    return () => clearTimeout(timer);
  }, [waiting]);

  if (!data?.length) return null;
  return (
    <section aria-label="Каталог из Google Таблицы" className="mb-6 flex flex-col gap-3">
      {data.map((sheet) => (
        <SheetCard
          key={sheet.id}
          sheet={sheet}
          refreshing={waiting?.id === sheet.id}
          onRefresh={() => setWaiting({ id: sheet.id, before: sheet.checked_at })}
          onSaved={(next) => {
            void mutate(
              data.map((item) => (item.id === next.id ? next : item)),
              { revalidate: false },
            );
            onChanged();
          }}
        />
      ))}
    </section>
  );
}

function SheetCard({
  sheet,
  refreshing,
  onRefresh,
  onSaved,
}: {
  sheet: SheetState;
  refreshing: boolean;
  onRefresh: () => void;
  onSaved: (sheet: SheetState) => void;
}) {
  const [busy, setBusy] = useState<"switch" | "refresh" | "hide" | "keep" | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const params = { path: { sheet_id: sheet.id } };

  async function run(kind: NonNullable<typeof busy>, action: () => Promise<void>) {
    setBusy(kind);
    setFailure(null);
    try {
      await action();
    } catch (problem) {
      setFailure(problem);
    } finally {
      setBusy(null);
    }
  }

  const decide = (action: "hide" | "keep") =>
    run(action, async () =>
      onSaved(
        await unwrap(api.POST("/catalog/sheets/{sheet_id}/missing", { params, body: { action } })),
      ),
    );

  return (
    <div className="flex flex-col gap-4 panel p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <Sheet className="mt-0.5 size-5 shrink-0" aria-hidden />
          <div className="min-w-0">
            <a
              href={sheet.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium underline underline-offset-4"
            >
              Google Таблица
            </a>
            <p className="text-sm text-steel" role="status">
              {refreshing ? "Обновляем каталог из таблицы" : checkedText(sheet)}. В каталоге{" "}
              {goods(sheet.products)} из неё.
            </p>
          </div>
        </div>
        <Button
          variant="secondary"
          loading={busy === "refresh" || refreshing}
          disabled={busy !== null || refreshing}
          onClick={() =>
            void run("refresh", async () => {
              await unwrap(api.POST("/catalog/sheets/{sheet_id}/sync", { params }));
              onRefresh();
            })
          }
        >
          <RefreshCw aria-hidden />
          Обновить сейчас
        </Button>
      </div>
      {sheet.error && (
        <Notice kind="error">
          {SYNC_ERRORS[sheet.error] ??
            apiMessage(sheet.error) ??
            "Таблицу не получилось прочитать."}{" "}
          Товары в каталоге остались прежними.
        </Notice>
      )}
      {sheet.pending > 0 && (
        <Notice kind="warning">
          <p className="font-medium">Из таблицы пропало {goods(sheet.pending)}</p>
          <p className="mt-1 break-words">
            {pendingText(sheet)}. Бот пока их предлагает. Решите, что с ними делать.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              loading={busy === "hide"}
              disabled={busy !== null}
              onClick={() => void decide("hide")}
            >
              Скрыть от покупателей
            </Button>
            <Button
              variant="secondary"
              loading={busy === "keep"}
              disabled={busy !== null}
              onClick={() => void decide("keep")}
            >
              Оставить в каталоге
            </Button>
          </div>
        </Notice>
      )}
      <Switch
        checked={sheet.auto_sync}
        disabled={busy !== null}
        label="Обновлять каталог самостоятельно"
        hint="Проверяем таблицу каждые полчаса. Если в ней что-то изменилось, цены и остатки из таблицы заменят те, что вы поправили здесь."
        onChange={(auto_sync) =>
          void run("switch", async () =>
            onSaved(
              await unwrap(
                api.PATCH("/catalog/sheets/{sheet_id}", { params, body: { auto_sync } }),
              ),
            ),
          )
        }
      />
      {sheet.hidden > 0 && (
        <p className="text-sm text-steel">
          Скрыто {goods(sheet.hidden)}, которых больше нет в таблице. Появятся в ней снова, вернутся
          и в каталог.
        </p>
      )}
      {sheet.skipped > 0 && (
        <details className="text-sm">
          <summary className="min-h-11 py-2 font-medium sm:min-h-10">
            {count(sheet.skipped)}{" "}
            {plural(sheet.skipped, "строка пропущена", "строки пропущены", "строк пропущено")}
          </summary>
          <ul className="mt-1 flex max-h-60 flex-col gap-1.5 overflow-y-auto break-words text-steel">
            {sheet.skipped_rows.map((item, index) => (
              <li key={index}>
                {item.row != null && (
                  <span className="font-medium text-ink">Строка {String(item.row)}: </span>
                )}
                {String(item.reason)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <FormError error={failure} />
    </div>
  );
}

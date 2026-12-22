"use client";

import { Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Empty, FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { SearchForm, type TenderSearch } from "./forms";
import { regionName } from "./regions";

function SearchRow({
  search,
  isOwner,
  onEdit,
  onChanged,
}: {
  search: TenderSearch;
  isOwner: boolean;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function act(run: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await run();
      onChanged();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const path = { params: { path: { search_id: search.id } } };
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={cn("font-semibold wrap-anywhere", !search.is_active && "text-steel")}>
            {search.name}
            {!search.is_active && (
              <span className="ml-2 rounded-sm bg-haze px-1.5 py-0.5 text-xs font-normal text-ink">
                на паузе
              </span>
            )}
          </p>
          <p className="mt-0.5 text-sm text-steel">
            {[
              `нашли ${search.found}`,
              search.last_checked_at && `проверили ${fullDate(search.last_checked_at)}`,
              (search.amount_min !== null || search.amount_max !== null) &&
                `сумма ${search.amount_min !== null ? `от ${money(search.amount_min)} ` : ""}${
                  search.amount_max !== null ? `до ${money(search.amount_max)}` : ""
                }`.trim(),
            ]
              .filter(Boolean)
              .join(", ")
              .replace(/^./, (first) => first.toUpperCase())}
          </p>
        </div>
        {isOwner && (
          <div className="flex flex-wrap gap-1">
            <Button
              variant="ghost"
              loading={busy}
              onClick={() =>
                void act(() =>
                  unwrap(
                    api.PATCH("/tenders/searches/{search_id}", {
                      ...path,
                      body: { is_active: !search.is_active },
                    }),
                  ),
                )
              }
            >
              {search.is_active ? "Пауза" : "Включить"}
            </Button>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label="Изменить поиск"
              onClick={onEdit}
            >
              <Pencil aria-hidden />
            </Button>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label={`Удалить поиск «${search.name}»`}
              disabled={busy}
              onClick={() =>
                void act(() => unwrap(api.DELETE("/tenders/searches/{search_id}", path)))
              }
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {search.keywords.map((word) => (
          <Chip key={word}>{word}</Chip>
        ))}
        {search.minus_words.map((word) => (
          <Chip key={`minus-${word}`} className="bg-paper text-steel ring-1 ring-line">
            без «{word}»
          </Chip>
        ))}
        {search.regions.map((code) => (
          <Chip key={`kato-${code}`} className="bg-sky-soft">
            {regionName(code)}
          </Chip>
        ))}
      </div>
      <FormError error={error} />
    </li>
  );
}

export function Searches({
  source,
  isOwner,
}: {
  source: Schemas["TenderSourceOut"] | undefined;
  isOwner: boolean;
}) {
  const { mutate: mutateAll } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR("/tenders/searches", () =>
    unwrap(api.GET("/tenders/searches")),
  );
  const [editing, setEditing] = useState<TenderSearch | "new" | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  const [checked, setChecked] = useState<Schemas["TenderCheckOut"] | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  function open(target: TenderSearch | "new") {
    opener.current = document.activeElement as HTMLElement | null;
    setEditing(target);
  }

  function close() {
    setEditing(null);
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function check() {
    setChecking(true);
    setCheckError(null);
    setChecked(null);
    try {
      setChecked(await unwrap(api.POST("/tenders/check")));
      void mutate();
      void mutateAll((key) => typeof key === "string" && key.startsWith("/tenders"));
    } catch (failure) {
      setCheckError(failure);
    } finally {
      setChecking(false);
    }
  }

  const searches = data ?? [];
  const canCheck = Boolean(source?.connected) && searches.some((search) => search.is_active);

  return (
    <Section
      className="mt-8"
      title="Что ищем"
      description="Раз в час проверяем goszakup.gov.kz по этим словам и пишем о новых лотах в Telegram."
      actions={
        <div className="flex flex-wrap gap-2">
          {canCheck && (
            <Button variant="secondary" loading={checking} onClick={() => void check()}>
              <RefreshCw aria-hidden />
              Проверить сейчас
            </Button>
          )}
          {isOwner && searches.length > 0 && (
            <Button variant="secondary" onClick={() => open("new")}>
              <Plus aria-hidden />
              Добавить поиск
            </Button>
          )}
        </div>
      }
    >
      {source && !source.connected && (
        <Notice className="mb-4">
          Автопоиск по goszakup.gov.kz пока не подключён: нужен токен API портала. Лоты с любой
          площадки можно добавлять вручную — сроки, расчёт и чек-лист работают.
        </Notice>
      )}
      {isLoading && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      <FormError error={checkError} />
      {checked && (
        <Notice kind="success" className="mb-3">
          Проверили. Подходящих лотов: {checked.found}, из них новых: {checked.new}.
          {checked.errors > 0 && " Часть поисков не ответила — попробуем ещё раз через час."}
        </Notice>
      )}
      {data && searches.length === 0 && (
        <Empty
          title="Пока нечего искать"
          action={
            isOwner ? (
              <Button onClick={() => open("new")}>
                <Plus aria-hidden />
                Добавить поиск
              </Button>
            ) : undefined
          }
        >
          {isOwner
            ? "Напишите, что вы продаёте, например «бумага офисная, картриджи». Подходящие лоты появятся здесь сами."
            : "Поиски добавляет владелец магазина."}
        </Empty>
      )}
      {searches.length > 0 && (
        <ul className="divide-y divide-line">
          {searches.map((search) => (
            <SearchRow
              key={search.id}
              search={search}
              isOwner={isOwner}
              onEdit={() => open(search)}
              onChanged={() => void mutate()}
            />
          ))}
        </ul>
      )}
      {editing && (
        <Modal title={editing === "new" ? "Новый поиск" : "Изменить поиск"} onClose={close}>
          <SearchForm
            search={editing === "new" ? undefined : editing}
            onCancel={close}
            onSaved={() => {
              void mutate();
              close();
            }}
          />
        </Modal>
      )}
    </Section>
  );
}

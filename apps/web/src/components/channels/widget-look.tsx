"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { SelectField, TextArea, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { cn } from "@/lib/utils";

type Channel = Schemas["ChannelOut"];
type Look = Schemas["WidgetConfig"];

const COLORS = [
  { value: "#006c82", name: "Бирюзовый" },
  { value: "#0a7d5a", name: "Зелёный" },
  { value: "#1d4ed8", name: "Синий" },
  { value: "#6d3bd1", name: "Фиолетовый" },
  { value: "#c2255c", name: "Малиновый" },
  { value: "#c2410c", name: "Терракотовый" },
  { value: "#ffc93c", name: "Жёлтый" },
  { value: "#1f2937", name: "Графитовый" },
];

const PREVIEW_PAGE = `<!doctype html><html lang="ru"><body style="margin:0;background:#fff"><script src="/widget.js" data-key="preview" data-api="https://preview.invalid" data-preview='{"online":true}'></script></body></html>`;

function draftOf(channel: Channel) {
  const saved = channel.widget;
  return {
    title: saved?.title ?? "",
    greeting: saved?.greeting ?? "",
    color: saved?.color ?? COLORS[0].value,
    side: saved?.side ?? "right",
    language: saved?.language ?? "auto",
    invite: saved?.invite ?? "",
    delay: String(saved?.invite_delay ?? 20),
    own: saved?.starters !== null && saved?.starters !== undefined,
    starters: (saved?.starters ?? []).join("\n"),
  };
}

type Draft = ReturnType<typeof draftOf>;

function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export function lookOf(draft: Draft, base: Look): Look {
  const texts = (lang: "ru" | "kk") => ({
    greeting: draft.greeting.trim() || base.texts[lang].greeting,
    starters: draft.own ? lines(draft.starters) : base.texts[lang].starters,
  });
  return {
    ...base,
    online: true,
    title: draft.title.trim() || base.title,
    color: draft.color,
    side: draft.side,
    language: draft.language === "auto" ? "ru" : draft.language,
    invite: draft.invite.trim(),
    texts: { ru: texts("ru"), kk: texts("kk") },
  };
}

function Preview({ look }: { look: Look }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const send = () => frame.current?.contentWindow?.postMessage({ satushyPreview: look }, "*");
  useEffect(send, [look]);
  return (
    <div className="h-[34rem] w-full max-w-[25rem] overflow-hidden rounded-md border border-line">
      <iframe
        ref={frame}
        title="Так чат увидит покупатель"
        srcDoc={PREVIEW_PAGE}
        sandbox="allow-scripts"
        onLoad={send}
        className="h-[42.5rem] w-[31.25rem] origin-top-left scale-80"
      />
    </div>
  );
}

function Form({
  channel,
  base,
  onSaved,
  onClose,
}: {
  channel: Channel;
  base: Look;
  onSaved: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(channel));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const look = useMemo(() => lookOf(draft, base), [draft, base]);
  const own = lines(draft.starters);
  const tooMany = draft.own && own.length > 4;
  const tooLong = draft.own && own.some((line) => line.length > 80);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (tooMany || tooLong) return;
    setBusy(true);
    setError(null);
    try {
      await unwrap(
        api.PATCH("/channels/{channel_id}", {
          params: { path: { channel_id: channel.id } },
          body: {
            widget: {
              title: draft.title.trim() || null,
              greeting: draft.greeting.trim() || null,
              color: draft.color,
              side: draft.side,
              language: draft.language,
              invite: draft.invite.trim() || null,
              invite_delay: Number(draft.delay),
              starters: draft.own ? own : null,
            },
          },
        }),
      );
      await onSaved();
      onClose();
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-x-8 gap-y-6 md:grid-cols-[minmax(0,1fr)_25rem]">
      <form onSubmit={submit} className="flex min-w-0 flex-col gap-5">
        <TextField
          label="Заголовок"
          maxLength={80}
          placeholder={base.title}
          value={draft.title}
          onChange={(event) => change({ title: event.target.value })}
        />
        <TextArea
          label="Приветствие"
          hint="Если оставить пустым, возьмём приветствие бота."
          rows={2}
          maxLength={500}
          placeholder={base.texts.ru.greeting}
          value={draft.greeting}
          onChange={(event) => change({ greeting: event.target.value })}
        />
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Цвет</legend>
          <div className="flex flex-wrap items-center gap-2">
            {COLORS.map(({ value, name }) => (
              <button
                key={value}
                type="button"
                aria-label={name}
                title={name}
                aria-pressed={draft.color === value}
                onClick={() => change({ color: value })}
                style={{ backgroundColor: value }}
                className={cn(
                  "size-10 rounded-full ring-offset-2 ring-offset-paper",
                  draft.color === value ? "ring-2 ring-ink" : "hover:ring-2 hover:ring-control",
                )}
              />
            ))}
            <label className="flex min-h-10 items-center gap-2 rounded-md border border-line px-3 text-sm">
              Свой
              <input
                type="color"
                value={draft.color}
                onChange={(event) => change({ color: event.target.value })}
                className="h-6 w-8 cursor-pointer"
              />
            </label>
          </div>
        </fieldset>
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField
            label="Где кнопка"
            value={draft.side}
            onChange={(event) => change({ side: event.target.value as Draft["side"] })}
          >
            <option value="right">Справа внизу</option>
            <option value="left">Слева внизу</option>
          </SelectField>
          <SelectField
            label="Язык кнопок"
            value={draft.language}
            onChange={(event) => change({ language: event.target.value as Draft["language"] })}
          >
            <option value="auto">Как на сайте</option>
            <option value="ru">Русский</option>
            <option value="kk">Казахский</option>
          </SelectField>
        </div>
        <SelectField
          label="Вопросы-подсказки"
          value={draft.own ? "own" : "auto"}
          onChange={(event) => {
            const mine = event.target.value === "own";
            change({
              own: mine,
              starters:
                mine && !draft.starters ? base.texts.ru.starters.join("\n") : draft.starters,
            });
          }}
        >
          <option value="auto">Подбирать по каталогу и правилам</option>
          <option value="own">Написать свои</option>
        </SelectField>
        {draft.own && (
          <TextArea
            label="Свои вопросы"
            hint="До четырёх, каждый с новой строки. Пусто — чат без подсказок."
            rows={4}
            value={draft.starters}
            error={
              tooMany
                ? "Оставьте не больше четырёх вопросов"
                : tooLong
                  ? "Один вопрос — до 80 символов"
                  : undefined
            }
            onChange={(event) => change({ starters: event.target.value })}
          />
        )}
        <div className="grid items-start gap-5 sm:grid-cols-[minmax(0,1fr)_9rem]">
          <TextField
            label="Приглашение у кнопки"
            hint="Появится один раз за визит. Пусто — не показывать."
            maxLength={80}
            placeholder="Помочь с выбором?"
            value={draft.invite}
            onChange={(event) => change({ invite: event.target.value })}
          />
          <SelectField
            label="Когда"
            value={draft.delay}
            disabled={!draft.invite.trim()}
            onChange={(event) => change({ delay: event.target.value })}
          >
            {[...new Set(["10", "20", "40", "60", draft.delay])].map((seconds) => (
              <option key={seconds} value={seconds}>
                Через {seconds} с
              </option>
            ))}
          </SelectField>
        </div>
        <FormError error={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" loading={busy}>
            Сохранить
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Отмена
          </Button>
        </div>
      </form>
      <div className="min-w-0">
        <Preview look={look} />
        <p className="mt-2 text-xs text-steel">
          На сайте изменения появятся в течение пяти минут, код менять не нужно.
        </p>
      </div>
    </div>
  );
}

export function WidgetLook({
  channel,
  refresh,
}: {
  channel: Channel;
  refresh: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const { data, error, mutate } = useSWR(open ? `/channels/${channel.id}/look` : null, () =>
    unwrap(
      api.GET("/channels/{channel_id}/look", { params: { path: { channel_id: channel.id } } }),
    ),
  );
  function close() {
    setOpen(false);
    opener.current?.focus();
  }
  return (
    <>
      <Button ref={opener} variant="secondary" onClick={() => setOpen(true)}>
        Оформить чат
      </Button>
      {open && (
        <Modal
          title="Оформление чата"
          onClose={close}
          className="sm:w-[min(58rem,calc(100%-2rem))]"
        >
          {error ? (
            <LoadError error={error} retry={() => void mutate()} />
          ) : data ? (
            <Form channel={channel} base={data} onSaved={refresh} onClose={close} />
          ) : (
            <Loading />
          )}
        </Modal>
      )}
    </>
  );
}

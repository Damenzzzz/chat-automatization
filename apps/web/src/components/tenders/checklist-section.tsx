"use client";

import { Download, FileText, Library, Paperclip, Plus, Trash2, Unlink } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { SelectField, TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate } from "@/lib/format";
import { cn } from "@/lib/utils";

import { DOCUMENT_ACCEPT, downloadFile, uploadDocument, type TenderDocument } from "./files";
import { type Tender } from "./forms";
import { DOCUMENT_WARNINGS, fileSize, type ChecklistItem } from "./tender-math";

type Patch = { checklist: ChecklistItem[] };

export function DocumentBadge({ document }: { document: TenderDocument }) {
  const warning = document.warning ? DOCUMENT_WARNINGS[document.warning] : null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-steel">
      <span className="inline-flex min-w-0 items-center gap-1">
        <FileText className="size-3.5 shrink-0" aria-hidden />
        <span className="wrap-anywhere">{document.title}</span>
      </span>
      {document.valid_until && (
        <span className="tnum">действует до {fullDate(document.valid_until)}</span>
      )}
      {warning && (
        <span
          className={cn(
            "rounded-sm px-1 font-medium",
            document.warning === "soon" ? "bg-haze text-ink" : "bg-alert-soft text-alert",
          )}
        >
          {warning}
        </span>
      )}
    </span>
  );
}

export function dayInput(value: string): string | undefined {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

function AttachForm({
  tender,
  item,
  onDone,
  onCancel,
}: {
  tender: Tender;
  item: ChecklistItem;
  onDone: (document: TenderDocument) => void;
  onCancel: () => void;
}) {
  const library = useSWR("/tenders/documents", () => unwrap(api.GET("/tenders/documents")));
  const [picked, setPicked] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [validUntil, setValidUntil] = useState("");
  const [toLibrary, setToLibrary] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (picked) {
      const document = library.data?.find((entry) => entry.id === picked);
      if (document) onDone(document);
      return;
    }
    if (!file) return;
    setBusy(true);
    try {
      const document = await uploadDocument(file, {
        title: item.text,
        validUntil: dayInput(validUntil),
        tenderId: toLibrary ? undefined : tender.id,
      });
      onDone(document);
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => void submit(event)}>
      {library.isLoading && <Loading />}
      {library.error ? (
        <LoadError error={library.error} retry={() => void library.mutate()} />
      ) : null}
      {library.data && library.data.length > 0 && (
        <SelectField
          label="Из библиотеки компании"
          value={picked}
          onChange={(event) => setPicked(event.target.value)}
        >
          <option value="">Загружу новый файл</option>
          {library.data.map((document) => (
            <option key={document.id} value={document.id}>
              {document.title}
              {document.valid_until ? ` · до ${fullDate(document.valid_until)}` : ""}
            </option>
          ))}
        </SelectField>
      )}
      {!picked && (
        <>
          <TextField
            label="Файл"
            type="file"
            accept={DOCUMENT_ACCEPT}
            hint="PDF, Word, Excel, фото или архив, до 20 МБ."
            onChange={(event) => setFile(event.target.files?.[0] ?? null)}
          />
          <TextField
            label="Действует до"
            type="date"
            optional
            value={validUntil}
            hint="Для лицензий и справок: предупредим, если истечёт до вскрытия заявок."
            onChange={(event) => setValidUntil(event.target.value)}
          />
          <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-10">
            <input
              type="checkbox"
              className="size-4"
              checked={toLibrary}
              onChange={(event) => setToLibrary(event.target.checked)}
            />
            Сохранить в библиотеку компании, чтобы брать для других лотов
          </label>
        </>
      )}
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" loading={busy} disabled={!picked && !file}>
          Прикрепить
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Отмена
        </Button>
      </div>
    </form>
  );
}

function LotFiles({
  tender,
  linked,
  onChanged,
}: {
  tender: Tender;
  linked: Set<string>;
  onChanged: () => Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const files = tender.documents.filter(
    (document) => document.tender_id === tender.id && !linked.has(document.id),
  );

  async function act(id: string, run: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try {
      await run();
      await onChanged();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mt-5 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">Файлы лота</h3>
      {files.length === 0 && (
        <p className="mt-1 text-sm text-steel">
          Сюда можно сложить ТЗ, проект договора и свои черновики.
        </p>
      )}
      <ul className="mt-2 flex flex-col divide-y divide-line">
        {files.map((document) => (
          <li key={document.id} className="flex flex-wrap items-center gap-2 py-2">
            <span className="min-w-0 flex-1 basis-52">
              <DocumentBadge document={document} />
              <span className="block text-xs text-steel">{fileSize(document.size_bytes)}</span>
            </span>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label={`Скачать «${document.title}»`}
              onClick={() =>
                void act(document.id, () =>
                  downloadFile(`/tenders/documents/${document.id}/file`, document.file_name),
                )
              }
            >
              <Download aria-hidden />
            </Button>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label={`Перенести «${document.title}» в библиотеку`}
              loading={busy === document.id}
              onClick={() =>
                void act(document.id, () =>
                  unwrap(
                    api.PATCH("/tenders/documents/{document_id}", {
                      params: { path: { document_id: document.id } },
                      body: { library: true },
                    }),
                  ),
                )
              }
            >
              <Library aria-hidden />
            </Button>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label={`Удалить «${document.title}»`}
              onClick={() =>
                void act(document.id, () =>
                  unwrap(
                    api.DELETE("/tenders/documents/{document_id}", {
                      params: { path: { document_id: document.id } },
                    }),
                  ),
                )
              }
            >
              <Trash2 aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        accept={DOCUMENT_ACCEPT}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void act("upload", () => uploadDocument(file, { tenderId: tender.id }));
        }}
      />
      <Button
        variant="secondary"
        className="mt-2"
        loading={busy === "upload"}
        onClick={() => input.current?.click()}
      >
        <Plus aria-hidden />
        Загрузить файл
      </Button>
      <FormError error={error} />
    </div>
  );
}

export function ChecklistSection({
  tender,
  save,
  refresh,
}: {
  tender: Tender;
  save: (patch: Patch) => Promise<void>;
  refresh: () => Promise<void>;
}) {
  const items = tender.checklist;
  const [draft, setDraft] = useState("");
  const [attaching, setAttaching] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const documents = new Map(tender.documents.map((document) => [document.id, document]));
  const linked = new Set(items.flatMap((item) => (item.document_id ? [item.document_id] : [])));
  const risky = items.filter((item) => {
    const warning = item.document_id ? documents.get(item.document_id)?.warning : null;
    return warning === "expired" || warning === "before_deadline";
  }).length;

  async function add() {
    const text = draft.trim();
    if (!text) return;
    await save({ checklist: [...items, { text, done: false }] });
    setDraft("");
  }

  function closeAttach() {
    setAttaching(null);
    requestAnimationFrame(() => opener.current?.focus());
  }

  return (
    <Section title="Чек-лист и документы" description="Что собрать до подачи заявки.">
      {risky > 0 && (
        <Notice kind="error" className="mb-3">
          {risky === 1
            ? "Один документ истекает до вскрытия заявок или уже истёк. Обновите его."
            : `Документов, которые истекают до вскрытия или уже истекли: ${risky}. Обновите их.`}
        </Notice>
      )}
      {items.length === 0 && <p className="text-sm text-steel">Пока пусто.</p>}
      <ul className="flex flex-col gap-1">
        {items.map((item, index) => {
          const document = item.document_id ? documents.get(item.document_id) : undefined;
          return (
            <li key={`${index}-${item.text}`} className="flex items-start gap-1">
              <div className="min-w-0 flex-1">
                <label className="flex min-h-11 items-start gap-2 py-2 sm:min-h-10">
                  <input
                    type="checkbox"
                    className="mt-1 size-4 shrink-0"
                    checked={item.done}
                    onChange={() =>
                      void save({
                        checklist: items.map((other, at) =>
                          at === index ? { ...other, done: !other.done } : other,
                        ),
                      })
                    }
                  />
                  <span className={cn("wrap-anywhere", item.done && "text-steel line-through")}>
                    {item.text}
                  </span>
                </label>
                {document && (
                  <div className="-mt-1 mb-1 pl-6">
                    <DocumentBadge document={document} />
                  </div>
                )}
              </div>
              {document ? (
                <>
                  <Button
                    variant="ghost"
                    className="w-11 shrink-0 px-0"
                    aria-label={`Скачать документ к «${item.text}»`}
                    onClick={() => {
                      setError(null);
                      downloadFile(
                        `/tenders/documents/${document.id}/file`,
                        document.file_name,
                      ).catch(setError);
                    }}
                  >
                    <Download aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    className="w-11 shrink-0 px-0"
                    aria-label={`Открепить документ от «${item.text}»`}
                    onClick={() =>
                      void save({
                        checklist: items.map((other, at) =>
                          at === index ? { ...other, document_id: null } : other,
                        ),
                      })
                    }
                  >
                    <Unlink aria-hidden />
                  </Button>
                </>
              ) : (
                <Button
                  variant="ghost"
                  className="w-11 shrink-0 px-0"
                  aria-label={`Прикрепить документ к «${item.text}»`}
                  onClick={(event) => {
                    opener.current = event.currentTarget;
                    setAttaching(index);
                  }}
                >
                  <Paperclip aria-hidden />
                </Button>
              )}
              <Button
                variant="ghost"
                className="w-11 shrink-0 px-0"
                aria-label={`Убрать «${item.text}»`}
                onClick={() => void save({ checklist: items.filter((_, at) => at !== index) })}
              >
                <Trash2 aria-hidden />
              </Button>
            </li>
          );
        })}
      </ul>
      <FormError error={error} />
      <form
        className="mt-3 flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <TextField
          label="Новый пункт"
          className="min-w-0 flex-1 basis-56"
          value={draft}
          maxLength={300}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button type="submit" variant="secondary" disabled={!draft.trim() || items.length >= 50}>
          <Plus aria-hidden />
          Добавить
        </Button>
      </form>
      <LotFiles tender={tender} linked={linked} onChanged={refresh} />
      {attaching !== null && items[attaching] && (
        <Modal title={`Документ: ${items[attaching].text}`} onClose={closeAttach}>
          <AttachForm
            tender={tender}
            item={items[attaching]}
            onCancel={closeAttach}
            onDone={(document) => {
              const index = attaching;
              closeAttach();
              void save({
                checklist: items.map((other, at) =>
                  at === index ? { ...other, document_id: document.id, done: true } : other,
                ),
              });
            }}
          />
        </Modal>
      )}
    </Section>
  );
}

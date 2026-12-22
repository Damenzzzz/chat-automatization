"use client";

import { Download, Trash2 } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Empty, FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { DocumentBadge, dayInput } from "./checklist-section";
import { DOCUMENT_ACCEPT, downloadFile, uploadDocument, type TenderDocument } from "./files";
import { fileSize } from "./tender-math";

function UploadForm({ onDone }: { onDone: () => Promise<void> }) {
  const form = useRef<HTMLFormElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await uploadDocument(file, { title, validUntil: dayInput(validUntil) });
      form.current?.reset();
      setFile(null);
      setTitle("");
      setValidUntil("");
      await onDone();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      ref={form}
      className="mt-5 grid gap-4 border-t border-line pt-4 sm:grid-cols-2"
      onSubmit={(event) => void submit(event)}
    >
      <TextField
        label="Файл"
        type="file"
        accept={DOCUMENT_ACCEPT}
        className="sm:col-span-2"
        hint="PDF, Word, Excel, фото или архив, до 20 МБ."
        onChange={(event) => setFile(event.target.files?.[0] ?? null)}
      />
      <TextField
        label="Название"
        optional
        maxLength={300}
        value={title}
        hint="Например: лицензия на фармдеятельность. Без названия возьмём имя файла."
        onChange={(event) => setTitle(event.target.value)}
      />
      <TextField
        label="Действует до"
        type="date"
        optional
        value={validUntil}
        onChange={(event) => setValidUntil(event.target.value)}
      />
      <FormError error={error} />
      <div className="sm:col-span-2">
        <Button type="submit" loading={busy} disabled={!file}>
          Загрузить в библиотеку
        </Button>
      </div>
    </form>
  );
}

export function DocumentLibrary() {
  const { data, error, isLoading, mutate } = useSWR("/tenders/documents", () =>
    unwrap(api.GET("/tenders/documents")),
  );
  const [removing, setRemoving] = useState<TenderDocument | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  async function remove(document: TenderDocument) {
    setBusy(true);
    setActionError(null);
    try {
      await unwrap(
        api.DELETE("/tenders/documents/{document_id}", {
          params: { path: { document_id: document.id } },
        }),
      );
      setRemoving(null);
      await mutate();
    } catch (failure) {
      setActionError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section
      title="Библиотека документов"
      description="Лицензии, справки и уставные документы компании. Прикрепляйте их к чек-листу лота, не загружая заново."
    >
      {isLoading && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && data.length === 0 && (
        <Empty title="Документов пока нет">
          Загрузите то, что нужно почти в каждой заявке: лицензию, справку об отсутствии налоговой
          задолженности, устав. Укажите срок действия — предупредим заранее.
        </Empty>
      )}
      {data && data.length > 0 && (
        <ul className="divide-y divide-line">
          {data.map((document) => (
            <li key={document.id} className="flex flex-wrap items-center gap-2 py-2">
              <span className="min-w-0 flex-1 basis-60">
                <DocumentBadge document={document} />
                <span className="block text-xs text-steel">
                  {document.file_name} · {fileSize(document.size_bytes)}
                </span>
              </span>
              <Button
                variant="ghost"
                className="w-11 px-0"
                aria-label={`Скачать «${document.title}»`}
                onClick={() => {
                  setActionError(null);
                  downloadFile(`/tenders/documents/${document.id}/file`, document.file_name).catch(
                    setActionError,
                  );
                }}
              >
                <Download aria-hidden />
              </Button>
              <Button
                variant="ghost"
                className="w-11 px-0"
                aria-label={`Удалить «${document.title}»`}
                onClick={() => setRemoving(document)}
              >
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <FormError error={actionError} />
      <UploadForm
        onDone={async () => {
          await mutate();
        }}
      />
      {removing && (
        <Modal title="Удалить документ?" onClose={() => setRemoving(null)}>
          <p className="text-sm">
            «{removing.title}» пропадёт из библиотеки и из чек-листов лотов, к которым он
            прикреплён.
          </p>
          <FormError error={actionError} />
          <div className="mt-4 flex flex-wrap gap-2">
            <Button variant="danger" loading={busy} onClick={() => void remove(removing)}>
              Удалить
            </Button>
            <Button variant="ghost" onClick={() => setRemoving(null)}>
              Отмена
            </Button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

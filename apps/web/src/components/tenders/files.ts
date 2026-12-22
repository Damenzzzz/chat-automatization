import { apiFetch, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

function fileName(response: Response, fallback: string): string {
  const header = response.headers.get("content-disposition") ?? "";
  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
  if (encoded) {
    try {
      return decodeURIComponent(encoded);
    } catch {
      return fallback;
    }
  }
  return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback;
}

/** Скачивание через fetch: при ошибке API показываем понятный текст, а не страницу с JSON. */
export async function downloadFile(path: string, fallback: string): Promise<void> {
  const response = await apiFetch(new Request(`/api${path}`));
  if (!response.ok) {
    const json: unknown = await response.json().catch(() => ({}));
    await unwrap(Promise.resolve({ error: json, response }));
    return;
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName(response, fallback);
  link.click();
  URL.revokeObjectURL(url);
}

export type TenderDocument = Schemas["TenderDocumentOut"];

export async function uploadDocument(
  file: File,
  fields: { title?: string; validUntil?: string; tenderId?: string },
): Promise<TenderDocument> {
  const body = new FormData();
  body.append("file", file);
  if (fields.title?.trim()) body.append("title", fields.title.trim());
  if (fields.validUntil) body.append("valid_until", fields.validUntil);
  if (fields.tenderId) body.append("tender_id", fields.tenderId);
  const response = await apiFetch(new Request("/api/tenders/documents", { method: "POST", body }));
  const json: unknown = await response.json().catch(() => ({}));
  return unwrap(
    Promise.resolve(
      response.ok ? { data: json as TenderDocument, response } : { error: json, response },
    ),
  );
}

export const DOCUMENT_ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.zip";

"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback } from "react";

import { ApiError } from "@/lib/api/errors";

/** Запись по ссылке не нашлась: 404 или адрес, который сервер не принял как id (422). */
export function isMissing(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 422);
}

export function withParam(query: string, key: string, value: string | null): string {
  const next = new URLSearchParams(query);
  if (value === null) next.delete(key);
  else next.set(key, value);
  return next.toString();
}

/**
 * Открытая запись живёт в адресе (`?id=`): открытие добавляет шаг в историю, чтобы «Назад»
 * возвращал на прежнее место, закрытие заменяет адрес без `id`.
 */
export function useRecordParam(key = "id") {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const id = params.get(key);
  const query = params.toString();

  const open = useCallback(
    (value: string) => {
      const target = withParam(query, key, value);
      router.push(`${pathname}?${target}`, { scroll: false });
    },
    [router, pathname, query, key],
  );

  const close = useCallback(() => {
    const target = withParam(query, key, null);
    router.replace(target ? `${pathname}?${target}` : pathname, { scroll: false });
  }, [router, pathname, query, key]);

  return { id, open, close };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function looksLikeId(value: string | null | undefined): value is string {
  return !!value && UUID.test(value);
}

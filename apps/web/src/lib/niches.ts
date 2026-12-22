"use client";

import useSWR from "swr";

import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

/** Запасной список: сервер недоступен — регистрация всё равно работает. */
export const FALLBACK_NICHES = [
  "Цветы и подарки",
  "Автозапчасти",
  "Электроника",
  "Одежда и обувь",
  "Косметика",
  "Стройматериалы",
  "Салон красоты и барбершоп",
  "Клиника и стоматология",
  "Автосервис и шиномонтаж",
  "Курсы и обучение",
  "Другое",
];

export function useNiches(): { niches: Schemas["NicheOut"][]; titles: string[] } {
  const { data } = useSWR("/niches", () => unwrap(api.GET("/niches")), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  const niches = data ?? [];
  return { niches, titles: niches.length ? niches.map((niche) => niche.title) : FALLBACK_NICHES };
}

/** Сфера услуг: тот же поиск, что `find_niche` в API, — по ключу или названию. */
export function isServiceNiche(niches: Schemas["NicheOut"][], value: string | null | undefined) {
  const wanted = value?.trim().toLocaleLowerCase("ru");
  if (!wanted) return false;
  return niches.some(
    (niche) =>
      niche.service &&
      (niche.key.toLocaleLowerCase("ru") === wanted ||
        niche.title.toLocaleLowerCase("ru") === wanted),
  );
}

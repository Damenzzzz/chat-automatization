"use client";

import type { Schemas } from "@/lib/api/client";
import { useNiches } from "@/lib/niches";

export type NicheGroup = { label: string; titles: string[] };

/** Товары и услуги — отдельными группами, «Другое» остаётся последним. */
export function groupNiches(niches: Schemas["NicheOut"][]): NicheGroup[] {
  const titles = (service: boolean) =>
    niches
      .filter((niche) => niche.key !== "other" && niche.service === service)
      .map((niche) => niche.title);
  const other = niches.filter((niche) => niche.key === "other").map((niche) => niche.title);
  return [
    { label: "Товары", titles: titles(false) },
    { label: "Услуги", titles: titles(true) },
    { label: "Не нашли своё", titles: other },
  ].filter((group) => group.titles.length > 0);
}

/** Варианты для выбора сферы; `current` — своё значение, которого нет в списке. */
export function NicheOptions({ current }: { current?: string | null }) {
  const { niches, titles } = useNiches();
  const groups = groupNiches(niches);
  return (
    <>
      <option value="">Выберите</option>
      {current && !titles.includes(current) && <option>{current}</option>}
      {groups.length
        ? groups.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.titles.map((title) => (
                <option key={title}>{title}</option>
              ))}
            </optgroup>
          ))
        : titles.map((title) => <option key={title}>{title}</option>)}
    </>
  );
}

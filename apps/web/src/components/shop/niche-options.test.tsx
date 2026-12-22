import { describe, expect, it } from "vitest";

import { groupNiches } from "./niche-options";

describe("groupNiches", () => {
  const niche = (key: string, title: string, service: boolean) => ({
    key,
    title,
    service,
    hint: "",
    tone: "",
    greeting: "",
    rules: {},
  });

  it("разделяет товары и услуги и оставляет «Другое» последним", () => {
    expect(
      groupNiches([
        niche("flowers", "Цветы", false),
        niche("beauty", "Салон", true),
        niche("other", "Другое", false),
      ]),
    ).toEqual([
      { label: "Товары", titles: ["Цветы"] },
      { label: "Услуги", titles: ["Салон"] },
      { label: "Не нашли своё", titles: ["Другое"] },
    ]);
  });

  it("не показывает пустые группы", () => {
    expect(groupNiches([])).toEqual([]);
  });
});

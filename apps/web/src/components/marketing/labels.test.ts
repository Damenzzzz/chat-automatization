import { describe, expect, it } from "vitest";

import { OPT_OUT_FOOTER_KK, OPT_OUT_FOOTER_RU, renderPreviewText } from "./labels";

describe("renderPreviewText", () => {
  it("подставляет имя и добавляет строку отказа на нужном языке", () => {
    expect(renderPreviewText("Здравствуйте, {имя}! Новые пионы.", "Айгерим", "ru")).toBe(
      `Здравствуйте, Айгерим! Новые пионы.\n\n${OPT_OUT_FOOTER_RU}`,
    );
    expect(renderPreviewText("Сәлем, {имя}! Жаңа гүлдер.", "Әсем", "kk")).toBe(
      `Сәлем, Әсем! Жаңа гүлдер.\n\n${OPT_OUT_FOOTER_KK}`,
    );
  });

  it("аккуратно убирает {имя}, если имени нет", () => {
    expect(renderPreviewText("Здравствуйте, {имя}! Новые пионы.", null, "ru")).toBe(
      `Здравствуйте! Новые пионы.\n\n${OPT_OUT_FOOTER_RU}`,
    );
    expect(renderPreviewText("{имя}, загляните к нам!", "", "ru")).toBe(
      `Загляните к нам!\n\n${OPT_OUT_FOOTER_RU}`,
    );
  });
});

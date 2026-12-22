import { describe, expect, it } from "vitest";

import {
  fullText,
  gridDays,
  isoDay,
  localInput,
  nextOccasion,
  parseHashtags,
  stagesDone,
} from "./labels";

describe("posts labels", () => {
  it("строит неделю с понедельника и месяц полными неделями", () => {
    const week = gridDays(new Date(2026, 11, 22), "week");
    expect(week.map(isoDay)).toEqual([
      "2026-12-21",
      "2026-12-22",
      "2026-12-23",
      "2026-12-24",
      "2026-12-25",
      "2026-12-26",
      "2026-12-27",
    ]);
    const month = gridDays(new Date(2027, 2, 10), "month");
    expect(isoDay(month[0])).toBe("2027-03-01");
    expect(isoDay(month[month.length - 1])).toBe("2027-04-04");
    expect(month.length % 7).toBe(0);
  });

  it("собирает хэштеги и полный текст", () => {
    expect(parseHashtags("цветы, #букет  ##алматы")).toEqual(["#цветы", "#букет", "#алматы"]);
    expect(fullText(" Текст ", ["#a", "#b"])).toBe("Текст\n\n#a #b");
    expect(fullText("Текст", [])).toBe("Текст");
  });

  it("переводит время в значение поля datetime-local", () => {
    expect(localInput("2026-12-23T07:05:00Z")).toBe("2026-12-23T07:05");
    expect(localInput(null)).toBe("");
  });

  it("подсказывает ближайший праздник, но не дальше двух недель", () => {
    expect(nextOccasion(new Date(2026, 11, 23))?.title).toBe("Канун Нового года");
    expect(nextOccasion(new Date(2026, 3, 2))).toBeNull();
  });

  it("отмечает пройденные шаги поста", () => {
    const idea = { body: "", status: "idea", scheduled_at: null, image_source: null };
    expect(stagesDone(idea)).toMatchObject({ topic: true, text: false, image: false, time: false });
    const planned = { body: "Текст", status: "scheduled", scheduled_at: "x", image_source: "card" };
    expect(stagesDone(planned)).toMatchObject({ text: true, image: true, time: true, out: false });
  });
});

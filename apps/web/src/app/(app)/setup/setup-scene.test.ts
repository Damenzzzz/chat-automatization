import { describe, expect, it } from "vitest";

import { stageCaption, stageOf } from "./setup-scene";

describe("stageOf", () => {
  it("строит лавку по шагам", () => {
    expect(stageOf(1, false, false)).toEqual({ goods: false, seller: false, guest: false });
    expect(stageOf(2, false, false).goods).toBe(false);
    expect(stageOf(2, true, false).goods).toBe(true);
    expect(stageOf(3, false, false)).toEqual({ goods: true, seller: false, guest: false });
    expect(stageOf(4, false, false).seller).toBe(true);
    expect(stageOf(5, false, false).guest).toBe(false);
    expect(stageOf(5, false, true).guest).toBe(true);
  });

  it("подписывает, что изменилось", () => {
    expect(stageCaption(1, stageOf(1, false, false))).toBe("Юрта стоит, полки пока пустые.");
    expect(stageCaption(2, stageOf(2, true, false))).toBe("Товар лёг на прилавок.");
    expect(stageCaption(5, stageOf(5, false, true))).toMatch(/первый покупатель/);
  });
});

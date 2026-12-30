import { describe, expect, it } from "vitest";

import { isTyping, plainKey } from "./keys";

function press(key: string, target: EventTarget, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, ...init });
  Object.defineProperty(event, "target", { value: target });
  return event;
}

describe("plainKey", () => {
  it("отдаёт букву в нижнем регистре, если человек не печатает", () => {
    expect(plainKey(press("J", document.body))).toBe("j");
  });

  it("молчит в полях ввода и с модификаторами", () => {
    const field = document.createElement("textarea");
    expect(isTyping(field)).toBe(true);
    expect(plainKey(press("j", field))).toBeNull();
    expect(plainKey(press("k", document.body, { metaKey: true }))).toBeNull();
  });

  it("понимает клавишу в русской и казахской раскладке", () => {
    expect(plainKey(press("о", document.body, { code: "KeyJ" }))).toBe("j");
    expect(plainKey(press("Л", document.body, { code: "KeyK" }))).toBe("k");
    expect(plainKey(press("?", document.body, { code: "Digit7" }))).toBe("?");
  });
});

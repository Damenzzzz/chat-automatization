import { describe, expect, it } from "vitest";

import { parseIdentity, safeNext } from "./identity";

describe("parseIdentity", () => {
  it("распознаёт email и обрезает пробелы", () => {
    expect(parseIdentity("  owner@pion.kz ")).toEqual({ email: "owner@pion.kz" });
  });

  it("отклоняет некорректный email", () => {
    expect(parseIdentity("owner@")).toBeNull();
    expect(parseIdentity("@pion.kz")).toBeNull();
    expect(parseIdentity("owner@pion")).toBeNull();
    expect(parseIdentity("two words@pion.kz")).toBeNull();
  });

  it("нормализует номера Казахстана и СНГ с +7, 8 и 10 цифр с семёрки", () => {
    expect(parseIdentity("+7 (701) 123-45-67")).toEqual({ phone: "+77011234567" });
    expect(parseIdentity("8 701 123 45 67")).toEqual({ phone: "+77011234567" });
    expect(parseIdentity("77011234567")).toEqual({ phone: "+77011234567" });
    expect(parseIdentity("7011234567")).toEqual({ phone: "+77011234567" });
  });

  it("отклоняет пустые строки и неподходящие номера", () => {
    expect(parseIdentity("")).toBeNull();
    expect(parseIdentity("   ")).toBeNull();
    expect(parseIdentity("abc")).toBeNull();
    expect(parseIdentity("8011234567")).toBeNull();
    expect(parseIdentity("97011234567")).toBeNull();
    expect(parseIdentity("701123456")).toBeNull();
    expect(parseIdentity("+770112345678")).toBeNull();
  });
});

describe("safeNext", () => {
  it("пропускает только локальные пути от корня", () => {
    expect(safeNext("/dialogs")).toBe("/dialogs");
    expect(safeNext("/dialogs?id=12&filter=wait")).toBe("/dialogs?id=12&filter=wait");
  });

  it("подменяет пустые и внешние адреса на /overview", () => {
    expect(safeNext(null)).toBe("/overview");
    expect(safeNext("")).toBe("/overview");
    expect(safeNext("overview")).toBe("/overview");
    expect(safeNext("https://evil.example/overview")).toBe("/overview");
    expect(safeNext("//evil.example/overview")).toBe("/overview");
    expect(safeNext("/\\evil.example")).toBe("/overview");
    expect(safeNext("javascript:alert(1)")).toBe("/overview");
  });
});

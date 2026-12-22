import { describe, expect, it } from "vitest";

import { tryQuestions } from "./try-questions";

describe("tryQuestions", () => {
  it("узнаёт сферу по ключу, названию и словам владельца", () => {
    expect(tryQuestions("auto_parts")[0]).toMatch(/колодки/);
    expect(tryQuestions("Цветы и подарки")[0]).toMatch(/букеты/);
    expect(tryQuestions("цветы")[0]).toMatch(/букеты/);
    expect(tryQuestions("Автосервис и шиномонтаж")[0]).toMatch(/замена масла/);
    expect(tryQuestions("Фитнес и спортивные секции")[0]).toMatch(/абонемент/);
  });

  it("без сферы предлагает общие вопросы, один из них по-казахски", () => {
    const questions = tryQuestions(null);
    expect(questions).toHaveLength(3);
    expect(questions.some((question) => /[әғқңөұүһі]/.test(question))).toBe(true);
    expect(tryQuestions("что-то своё")).toEqual(questions);
  });
});

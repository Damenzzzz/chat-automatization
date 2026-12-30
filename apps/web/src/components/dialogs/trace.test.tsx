import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { HowBotFound } from "./trace";
import { describeStep, summarizeTrace, type TraceStep } from "./trace-summary";

const CHARGED: TraceStep = { node: "meter", charge: { charged_kzt: 4, price_kzt: 4 } };

describe("summarizeTrace", () => {
  it("считает пустым ход без шагов и без данных о модели", () => {
    expect(summarizeTrace({ steps: [] }).isEmpty).toBe(true);
    expect(summarizeTrace({ steps: [], model: "gemini-3.5-flash-lite" }).isEmpty).toBe(false);
  });

  it("помечает приветствие, разобранное правилом", () => {
    const summary = summarizeTrace({
      steps: [{ node: "understand", intent: "smalltalk", source: "shortcut" }, CHARGED],
      modelCalls: 1,
    });

    expect(summary.status).toBe("shortcut");
    expect(summary.statusLabel).toBe("простой ход");
    expect(summary.chargeKzt).toBe(4);
    expect(summary.reasons.map((reason) => reason.text)).toContain(
      "Дешевле: приветствие или благодарность разобраны правилом, без вызова модели.",
    );
  });

  it("показывает неуверенный поиск и вопрос без ответа", () => {
    const weak = summarizeTrace({
      steps: [{ node: "retrieve", query: "пионы", found: ["Пион розовый"], weak: true }],
      modelCalls: 2,
    });
    expect(weak.status).toBe("unanswered");
    expect(weak.statusLabel).toBe("неуверенно");

    const unanswered = summarizeTrace({
      steps: [{ node: "meter", unanswered: true }],
      modelCalls: 2,
    });
    expect(unanswered.statusLabel).toBe("не знал ответа");
  });

  it("считает сбоем недоставленный ответ, но не ответ песочницы", () => {
    const failed = summarizeTrace({
      steps: [{ node: "send", delivered: false, error: "timeout" }],
      delivered: false,
    });
    expect(failed.status).toBe("error");

    const sandbox = summarizeTrace({
      steps: [
        { node: "send", delivered: false },
        { node: "meter", sandbox: true },
      ],
      delivered: false,
    });
    expect(sandbox.status).toBe("normal");
  });

  it("объясняет, почему ход дороже", () => {
    const summary = summarizeTrace({
      steps: [
        { node: "understand", intent: "product", source: "llm", complexity: "high" },
        { node: "guard_out", ok: false, errors: ["цена 9 999 ₸ не из каталога"] },
        { node: "respond", retry: true },
        { node: "tools", calls: [{ name: "search_products", ok: true }] },
      ],
      modelCalls: 3,
      cachedTokens: 1200,
    });

    const texts = summary.reasons.map((reason) => reason.text).join(" ");
    expect(texts).toContain("сложный запрос");
    expect(texts).toContain("переписывался после проверки");
    expect(texts).toContain("дополнительные запросы");
    expect(texts).toContain("из кэша");
  });

  it("отмечает ход без модели при закончившемся балансе", () => {
    const summary = summarizeTrace({ steps: [{ node: "gate", ok: false, reason: "no_balance" }] });

    expect(summary.noModel).toBe(true);
    expect(summary.lines.map((line) => line.text)).toContain(
      "Баланс закончился, бот ответил шаблоном без модели.",
    );
  });
});

describe("describeStep", () => {
  it("объясняет, что бот увидел на фото", () => {
    const photos = [{ shot: "product", title: "букет роз" }];
    expect(describeStep({ node: "look", outcome: "product", photos })?.text).toBe(
      "Рассмотрел фото: товар «букет роз».",
    );
    expect(describeStep({ node: "look", outcome: "failed", photos: [] })?.tone).toBe("error");
    expect(describeStep({ node: "photo_reply", outcome: "receipt" })?.text).toContain(
      "оплату бот не подтверждает",
    );
    expect(describeStep({ node: "receive_photos", total: 1, saved: 1 })).toBeNull();
    expect(describeStep({ node: "receive_photos", total: 2, saved: 1 })?.tone).toBe("error");
  });

  it("называет голос с подсказками каталога и без них", () => {
    expect(describeStep({ node: "transcribe", hinted: true })?.text).toBe(
      "Голос распознан с подсказками каталога.",
    );
    expect(describeStep({ node: "transcribe", hinted: false })?.text).toBe(
      "Голос распознан без подсказок каталога.",
    );
    expect(describeStep({ node: "transcribe", failed: true })?.tone).toBe("error");
    expect(describeStep({ node: "campaign", delivered: true })?.text).toBe(
      "Сообщение из раздела «Рассылки».",
    );
  });

  it("показывает частичное списание при нехватке баланса", () => {
    expect(
      describeStep({ node: "meter", charge: { charged_kzt: 1, price_kzt: 4 } })?.text,
    ).toContain("из");
  });

  it("не падает на неизвестном шаге и на шаге без имени", () => {
    expect(describeStep({ node: "новый_шаг" })).toEqual({
      text: "Шаг «новый_шаг».",
      tone: "muted",
    });
    expect(describeStep({ node: "новый_шаг", ok: false })?.tone).toBe("warn");
    expect(describeStep({})?.text).toBe("Дополнительный шаг.");
    expect(describeStep({ node: "understand", slots: "мусор", lang: 5 })?.text).toBe(
      "Понял запрос: не определён.",
    );
  });
});

describe("HowBotFound", () => {
  it("сообщает, что разбор старого хода не сохранился", () => {
    render(<HowBotFound steps={[]} />);

    expect(screen.getByText("Разбор хода не сохранился")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("раскрывает сводку и шаги по кнопке", async () => {
    const user = userEvent.setup();
    render(
      <HowBotFound
        steps={[
          { node: "understand", intent: "product", source: "llm", lang: "ru" },
          { node: "retrieve", query: "пионы", found: ["Пион розовый"] },
          CHARGED,
        ]}
        model="gemini-3.5-flash-lite"
        latencyMs={2400}
        tokensIn={8200}
        tokensOut={310}
        modelCalls={2}
      />,
    );

    const toggle = screen.getByRole("button", { name: /Как бот нашёл ответ/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Вызовов модели")).not.toBeInTheDocument();

    await user.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Вызовов модели")).toBeInTheDocument();
    expect(screen.getByText("gemini-3.5-flash-lite")).toBeInTheDocument();
    expect(screen.getByText(/Искал в каталоге «пионы»/)).toBeInTheDocument();
    expect(screen.queryByText("Размышления")).not.toBeInTheDocument();
  });
});

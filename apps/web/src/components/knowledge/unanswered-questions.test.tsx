import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { lastDays, UnansweredQuestions } from "./unanswered-questions";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn() },
}));

const groups = [
  {
    question: "Қонаевқа жеткізу бар ма?",
    count: 3,
    ids: ["q-1", "q-2"],
    examples: ["Қонаевқа жеткізу бар ма?", "До Конаева довезёте?"],
    last_asked_at: "2026-12-20T10:00:00Z",
  },
];

function ok(data: unknown) {
  return { data, response: new Response(null, { status: 200 }) } as never;
}

function renderQuestions(editable = true, onLearned = vi.fn(), focusId: string | null = null) {
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <UnansweredQuestions editable={editable} focusId={focusId} onLearned={onLearned} />
    </SWRConfig>,
  );
  return onLearned;
}

describe("UnansweredQuestions", () => {
  beforeEach(() => {
    vi.mocked(api.GET).mockReset();
    vi.mocked(api.POST).mockReset();
  });

  it("берёт последние 30 дней включительно", () => {
    expect(lastDays(30, new Date(2026, 11, 23, 12))).toEqual({
      date_from: "2026-11-24",
      date_to: "2026-12-23",
    });
  });

  it("учит бота ответом прямо в строке вопроса", async () => {
    const user = userEvent.setup();
    vi.mocked(api.GET)
      .mockResolvedValueOnce(ok({ grouped_by: "text", total: 3, groups }))
      .mockResolvedValue(ok({ grouped_by: "text", total: 0, groups: [] }));
    vi.mocked(api.POST).mockResolvedValue(ok({ kb_chunk_id: "kb-1", resolved: 2 }));
    const onLearned = renderQuestions();

    const field = await screen.findByLabelText(`Ответ на вопрос: ${groups[0].question}`);
    expect(screen.getByRole("button", { name: "Научить бота" })).toBeDisabled();
    await user.type(field, "Да, 2 000 ₸");
    await user.click(screen.getByRole("button", { name: "Научить бота" }));

    expect(api.POST).toHaveBeenCalledWith("/unanswered/{unanswered_id}/answer", {
      params: { path: { unanswered_id: "q-1" } },
      body: { also_resolve: ["q-2"], answer: "Да, 2 000 ₸" },
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Бот запомнил ответ");
    expect(onLearned).toHaveBeenCalled();
  });

  it("скрывает вопрос без ответа", async () => {
    const user = userEvent.setup();
    vi.mocked(api.GET).mockResolvedValue(ok({ grouped_by: "text", total: 3, groups }));
    vi.mocked(api.POST).mockResolvedValue(ok({ resolved: 2 }));
    renderQuestions();

    await user.click(
      await screen.findByRole("button", {
        name: `Скрыть вопрос без ответа: ${groups[0].question}`,
      }),
    );
    expect(api.POST).toHaveBeenCalledWith("/unanswered/{unanswered_id}/dismiss", {
      params: { path: { unanswered_id: "q-1" } },
      body: { also_resolve: ["q-2"] },
    });
  });

  it("в демо показывает вопросы без поля ответа", async () => {
    vi.mocked(api.GET).mockResolvedValue(ok({ grouped_by: "text", total: 3, groups }));
    renderQuestions(false);

    expect(await screen.findByText(groups[0].question)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Научить бота" })).not.toBeInTheDocument();
  });

  it("открывает вопрос по ссылке за пределами первых пяти и ставит курсор в ответ", async () => {
    const many = Array.from({ length: 7 }, (_, index) => ({
      ...groups[0],
      question: `Вопрос ${index + 1}`,
      ids: [`id-${index + 1}`, `extra-${index + 1}`],
    }));
    vi.mocked(api.GET).mockResolvedValue(ok({ groups: many, total: 7 }));
    renderQuestions(true, vi.fn(), "extra-7");

    const field = await screen.findByRole("textbox", { name: "Ответ на вопрос: Вопрос 7" });
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.queryByRole("button", { name: /Показать ещё/ })).not.toBeInTheDocument();
  });

  it("говорит, что вопроса из ссылки уже нет", async () => {
    vi.mocked(api.GET).mockResolvedValue(ok({ groups, total: 1 }));
    renderQuestions(true, vi.fn(), "gone");
    expect(await screen.findByText(/Этого вопроса уже нет среди неотвеченных/)).toBeInTheDocument();
  });
});

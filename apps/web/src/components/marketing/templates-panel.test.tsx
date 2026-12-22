import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { renderTemplatePreview, templateProblems } from "./labels";
import { TemplatesPanel } from "./templates-panel";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

const ok = (data: unknown, status = 200) =>
  Promise.resolve({ data, response: new Response(null, { status }) }) as never;

const base = {
  channel_id: "ch-1",
  channel_name: "Пион WhatsApp",
  name: "satushy_abc",
  lang: "ru",
  category: "MARKETING",
  submitted_at: null,
  updated_at: "2026-12-20T10:00:00Z",
};

function renderPanel(isOwner = true) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <TemplatesPanel isOwner={isOwner} />
    </SWRConfig>,
  );
}

describe("templateProblems", () => {
  it("повторяет правила Meta, что и сервер", () => {
    expect(templateProblems("Здравствуйте, {имя}! Скидки.")).toEqual([]);
    expect(templateProblems("{имя}, привет")).toEqual(["template_variable_at_edge"]);
    expect(templateProblems("Цена {цена}.")).toEqual(["template_unknown_variable"]);
    expect(templateProblems("Привет, {имя}{имя}!")).toContain("template_variables_adjacent");
    expect(templateProblems("а".repeat(1025))).toEqual(["template_body_too_long"]);
    expect(templateProblems(" ")).toEqual(["template_body_empty"]);
  });

  it("подставляет нейтральное слово без имени", () => {
    expect(renderTemplatePreview("Привет, {имя}!", null, "ru")).toBe("Привет, друзья!");
    expect(renderTemplatePreview("Сәлем, {имя}!", "", "kk")).toBe("Сәлем, достар!");
  });
});

describe("TemplatesPanel", () => {
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("показывает статусы понятными словами и причину отказа", async () => {
    getMock.mockImplementation((path) =>
      path === "/templates"
        ? ok([
            {
              ...base,
              id: "t1",
              title: "Ёлки",
              body: "Привет, {имя}! Ёлки.",
              status: "approved",
              rejection_reason: null,
              submitted: true,
            },
            {
              ...base,
              id: "t2",
              title: "Скидки",
              body: "Скидки 90%!",
              status: "rejected",
              rejection_reason: "PROMOTIONAL",
              submitted: true,
            },
          ])
        : ok([{ id: "ch-1", type: "whatsapp", name: "Пион WhatsApp" }]),
    );
    renderPanel();

    expect(await screen.findByText("Одобрен")).toBeInTheDocument();
    expect(screen.getByText("Отклонён")).toBeInTheDocument();
    expect(screen.getByText("Причина отказа: PROMOTIONAL")).toBeInTheDocument();
    expect(screen.getByText(/Meta берёт плату/)).toBeInTheDocument();
    const rejected = screen.getByText("Скидки").closest("li");
    expect(rejected).not.toBeNull();
    expect(
      within(rejected as HTMLElement).getByRole("button", { name: "Изменить" }),
    ).toBeInTheDocument();
  });

  it("проверяет текст до отправки и отправляет шаблон на проверку", async () => {
    const user = userEvent.setup();
    getMock.mockImplementation((path) =>
      path === "/templates"
        ? ok([])
        : ok([{ id: "ch-1", type: "whatsapp", name: "Пион WhatsApp" }]),
    );
    postMock.mockImplementation((path) =>
      path === "/templates"
        ? ok({ ...base, id: "t-new", title: "Ёлки", body: "", status: "draft" }, 201)
        : ok({ ...base, id: "t-new", status: "pending" }),
    );
    renderPanel();

    await user.click(await screen.findByRole("button", { name: "Новый шаблон" }));
    await user.type(screen.getByLabelText("Название для себя"), "Ёлки");
    const body = screen.getByLabelText("Текст");
    await user.type(body, "{{имя}, привезли ёлки");
    await user.click(screen.getByRole("button", { name: "Отправить на проверку" }));
    expect(
      await screen.findByText("Meta не принимает {имя} в самом начале или в самом конце текста."),
    ).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();

    await user.clear(body);
    await user.type(body, "Здравствуйте, {{имя}! Привезли ёлки.");
    expect(screen.getByText("Здравствуйте, Айгерим! Привезли ёлки.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Отправить на проверку" }));

    expect(postMock).toHaveBeenCalledWith("/templates", {
      body: {
        channel_id: "ch-1",
        title: "Ёлки",
        lang: "ru",
        category: "MARKETING",
        body: "Здравствуйте, {имя}! Привезли ёлки.",
      },
    });
    expect(postMock).toHaveBeenCalledWith("/templates/{template_id}/submit", {
      params: { path: { template_id: "t-new" } },
    });
  });

  it("без WhatsApp предлагает подключить канал", async () => {
    getMock.mockImplementation((path) =>
      path === "/templates" ? ok([]) : ok([{ id: "ch-2", type: "telegram", name: "Бот" }]),
    );
    renderPanel();
    expect(await screen.findByRole("link", { name: "Подключить WhatsApp" })).toHaveAttribute(
      "href",
      "/channels",
    );
  });
});

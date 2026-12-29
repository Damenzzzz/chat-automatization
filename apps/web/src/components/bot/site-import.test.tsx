import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { appliedText, progressText, SiteImport } from "./site-import";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn() },
}));

const session = {
  shop: { links: { website: "https://pion.kz" } },
  isOwner: true,
};

vi.mock("@/components/shell/session", () => ({ useSession: () => session }));

function ok<T>(data: T) {
  return Promise.resolve({ data, response: new Response(null, { status: 200 }) });
}

function fail(status: number, detail: string) {
  return Promise.resolve({ error: { detail }, response: new Response(null, { status }) });
}

const DRAFT = {
  about: "Цветы в Алматы.",
  greeting: "Здравствуйте!",
  rules: [{ key: "delivery", text: "По Алматы 2 000 ₸." }],
  articles: [
    { id: "a1", kind: "address", title: "Адрес", text: "ул. Абая, 150" },
    { id: "a2", kind: "returns", title: "Возврат", text: "14 дней с чеком." },
  ],
  products: [
    { id: "p1", name: "Роза красная", price: 1500 },
    { id: "p2", name: "Ваза", price: null },
  ],
  pages: 3,
  dropped: 1,
};

function renderImport(onDone = vi.fn()) {
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <SiteImport onDone={onDone} />
    </SWRConfig>,
  );
  return onDone;
}

describe("SiteImport", () => {
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);
  const deleteMock = vi.mocked(api.DELETE);

  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
    deleteMock.mockReset();
    session.isOwner = true;
  });

  it("подставляет сайт магазина и запускает чтение", async () => {
    const user = userEvent.setup();
    getMock.mockReturnValue(ok({ status: "idle" }) as never);
    postMock.mockReturnValue(
      ok({ status: "reading", url: "https://pion.kz", progress: { stage: "queued" } }) as never,
    );
    renderImport();

    const field = await screen.findByLabelText("Адрес сайта");
    expect(field).toHaveValue("https://pion.kz");
    await user.click(screen.getByRole("button", { name: "Прочитать сайт" }));

    expect(postMock).toHaveBeenCalledWith("/bot-assemble", { body: { url: "https://pion.kz" } });
    expect(await screen.findByText("Готовимся читать сайт")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Остановить" })).toBeInTheDocument();
  });

  it("объясняет ошибку адреса человеческим языком", async () => {
    const user = userEvent.setup();
    getMock.mockReturnValue(ok({ status: "idle" }) as never);
    postMock.mockReturnValue(fail(422, "site_url_private") as never);
    renderImport();

    await user.click(await screen.findByRole("button", { name: "Прочитать сайт" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Этот адрес закрыт для чтения. Укажите сайт, который открывается из интернета.",
    );
  });

  it("показывает причину неудачного чтения", async () => {
    getMock.mockReturnValue(ok({ status: "failed", error: "site_robots_denied" }) as never);
    renderImport();
    expect(await screen.findByText(/Сайт просит роботов его не читать/)).toBeInTheDocument();
  });

  it("добавляет в бота только отмеченное и с правками", async () => {
    const user = userEvent.setup();
    getMock.mockReturnValue(ok({ status: "ready", started_at: "t", draft: DRAFT }) as never);
    postMock.mockReturnValue(
      ok({
        profile_version: 2,
        articles_added: 1,
        articles_skipped: 0,
        products_added: 1,
        products_skipped: 1,
      }) as never,
    );
    const onDone = renderImport();

    expect(await screen.findByText("Роза красная")).toBeInTheDocument();
    expect(screen.getByText("1 500 ₸")).toBeInTheDocument();
    expect(screen.getByText("цены нет")).toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "Приветствие" }));
    await user.click(screen.getByRole("checkbox", { name: "Адрес" }));
    await user.click(screen.getByRole("checkbox", { name: "Ваза" }));
    const delivery = screen.getByRole("textbox", { name: "Доставка" });
    await user.clear(delivery);
    await user.type(delivery, "По Алматы 2 500 ₸.");

    await user.click(screen.getByRole("button", { name: "Добавить в бота" }));

    expect(postMock).toHaveBeenCalledWith("/bot-assemble/apply", {
      body: {
        about: "Цветы в Алматы.",
        greeting: null,
        rules: [{ key: "delivery", text: "По Алматы 2 500 ₸." }],
        articles: [{ title: "Возврат", text: "14 дней с чеком." }],
        products: [{ id: "p1" }],
      },
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Добавили в бота настройки, 1 статью, 1 товар.",
    );
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("советует, что делать, если на сайте ничего не нашлось", async () => {
    getMock.mockReturnValue(
      ok({
        status: "ready",
        started_at: "t",
        draft: { rules: [], articles: [], products: [], pages: 2, dropped: 0 },
      }) as never,
    );
    renderImport();
    expect(await screen.findByText("На сайте не нашлось, что взять")).toBeInTheDocument();
    expect(screen.getByText(/Дайте ссылку прямо на страницу доставки/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Попробовать другую ссылку" })).toBeInTheDocument();
  });

  it("не показывается менеджеру", () => {
    session.isOwner = false;
    const { container } = render(<SiteImport />);
    expect(container).toBeEmptyDOMElement();
    expect(getMock).not.toHaveBeenCalled();
  });
});

describe("тексты", () => {
  it("ход чтения", () => {
    expect(
      progressText({
        status: "reading",
        progress: { stage: "pages", pages_read: 3, pages_limit: 8 },
      }),
    ).toBe("Читаем страницы: 3 из 8");
    expect(
      progressText({
        status: "reading",
        progress: { stage: "thinking", pages_read: 8, pages_limit: 8 },
      }),
    ).toBe("Страницы прочитаны, собираем черновик");
  });

  it("итог применения", () => {
    expect(
      appliedText({
        profile_version: null,
        articles_added: 0,
        articles_skipped: 2,
        products_added: 0,
        products_skipped: 1,
      }),
    ).toBe("Нового ничего не добавили. Уже были в боте и остались как есть: 3.");
  });
});

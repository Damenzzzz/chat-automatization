import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { PostsView } from "./view";

const pushMock = vi.fn();
let currentSearch = "";
const { session } = vi.hoisted(() => ({ session: { isOwner: true } }));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() },
  apiFetch: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => session,
}));

const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;

function post(overrides: Record<string, unknown> = {}) {
  return {
    id: "post-1",
    topic: "Привоз пионов",
    kind: "new_arrival",
    body: "Свежие пионы уже в магазине.",
    hashtags: ["#пионы"],
    lang: "ru",
    platforms: ["telegram"],
    products: [{ id: "prod-1", name: "Букет пионов", price: 32000, image: null }],
    image_source: null,
    image_url: null,
    image_version: null,
    scheduled_at: "2026-12-23T07:00:00Z",
    status: "draft",
    external_id: null,
    reminded_at: null,
    published_at: null,
    error: null,
    created_at: "2026-12-20T09:00:00Z",
    updated_at: "2026-12-20T09:00:00Z",
    ...overrides,
  };
}

const settings = {
  bot_connected: true,
  telegram_channel_title: "Цветы Пион",
  owner_telegram_linked: false,
};

function renderPosts() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <PostsView />
    </SWRConfig>,
  );
}

describe("PostsView", () => {
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-22T09:00:00Z"));
    currentSearch = "";
    session.isOwner = true;
    getMock.mockReset();
    postMock.mockReset();
    pushMock.mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
    getMock.mockImplementation((path) => {
      if (path === "/posts/settings") return ok(settings);
      if (path === "/posts/{post_id}") return ok(post());
      return ok({ items: [post()] });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("показывает неделю с постом, канал и честный режим Instagram", async () => {
    session.isOwner = false;
    renderPosts();
    expect(await screen.findByText("Цветы Пион")).toBeInTheDocument();
    expect(screen.getByText(/Сами в Instagram не публикуем/)).toBeInTheDocument();
    expect((await screen.findAllByText("Привоз пионов")).length).toBeGreaterThan(0);
    expect(getMock).toHaveBeenCalledWith("/posts", {
      params: { query: { start: "2026-12-21", end: "2026-12-27" } },
    });
    expect(screen.queryByRole("button", { name: "Составить план" })).toBeNull();
  });

  it("составляет план и показывает, сколько идей добавлено", async () => {
    const user = userEvent.setup();
    getMock.mockImplementation((path) =>
      path === "/posts/settings" ? ok(settings) : ok({ items: [] }),
    );
    postMock.mockImplementation(() => ok({ items: [post({ status: "idea" })] }));
    renderPosts();

    expect(await screen.findByText("В эти дни постов нет")).toBeInTheDocument();
    await user.click(screen.getAllByRole("button", { name: "Составить план" })[0]);
    const dialog = await screen.findByRole("dialog", { name: "План на неделю" });
    await user.selectOptions(within(dialog).getByLabelText("Сколько постов"), "3");
    await user.click(within(dialog).getByRole("button", { name: "Составить план" }));

    expect(postMock).toHaveBeenCalledWith("/posts/plan", {
      body: { start: "2026-12-22", count: 3, lang: "ru" },
    });
    expect(await screen.findByText(/Добавили идей в план: 1/)).toBeInTheDocument();
  });

  it("публикует пост только после подтверждения", async () => {
    const user = userEvent.setup();
    currentSearch = "id=post-1";
    postMock.mockImplementation(() => ok(post({ status: "scheduled" })));
    renderPosts();

    await user.click(await screen.findByRole("button", { name: "Опубликовать сейчас" }));
    expect(postMock).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog", { name: "Опубликовать сейчас?" });
    expect(within(dialog).getByText(/Telegram-канал «Цветы Пион»/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Опубликовать" }));

    expect(postMock).toHaveBeenCalledWith("/posts/{post_id}/publish", {
      params: { path: { post_id: "post-1" } },
      body: { confirm: true, platforms: ["telegram"] },
    });
    expect(await screen.findByText("Пост отправлен на публикацию.")).toBeInTheDocument();
  });

  it("показывает ошибку публикации и копирует текст с хэштегами", async () => {
    currentSearch = "id=post-1";
    getMock.mockImplementation((path) =>
      path === "/posts/settings"
        ? ok(settings)
        : ok(post({ status: "failed", error: "uncertain" })),
    );
    renderPosts();
    expect(await screen.findByText(/Неизвестно, вышел ли пост/)).toBeInTheDocument();
    expect(screen.getByText(/Свежие пионы уже в магазине\.\s+#пионы/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Скопировать текст" })).toBeInTheDocument();
  });

  it("говорит, что поста нет, если ссылка устарела", async () => {
    currentSearch = "id=post-404";
    getMock.mockImplementation((path) => {
      if (path === "/posts/{post_id}") {
        return Promise.resolve({
          error: { detail: "post_not_found" },
          response: new Response(null, { status: 404 }),
        }) as never;
      }
      if (path === "/posts/settings") return ok(settings);
      return ok({ items: [] });
    });
    renderPosts();
    expect(await screen.findByText("Такого поста нет")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "К плану" })).toBeInTheDocument();
  });

  describe("с набранным текстом", () => {
    let calls: string[];

    async function openEdited(status: string) {
      const user = userEvent.setup();
      let current = post({ status });
      calls = [];
      const answer = (name: string, changes: object) => {
        calls.push(name);
        current = { ...current, ...changes, updated_at: `2026-12-22T09:00:0${calls.length}Z` };
        return ok(current);
      };
      getMock.mockImplementation((path) => {
        if (path === "/posts/settings") return ok(settings);
        if (path === "/posts/{post_id}") return ok(current);
        return ok({ items: [current] });
      });
      vi.mocked(api.PATCH).mockImplementation(((_: string, { body }: { body: { body: string } }) =>
        answer("save", {
          body: body.body,
          status: current.status === "scheduled" ? "draft" : current.status,
        })) as never);
      postMock.mockImplementation(((path: string) =>
        path.endsWith("/cancel")
          ? answer("cancel", { status: "cancelled" })
          : answer("card", { image_source: "card" })) as never);
      currentSearch = "id=post-1";
      renderPosts();
      const text = await screen.findByLabelText("Текст поста");
      await user.clear(text);
      await user.type(text, "Новый текст");
      return user;
    }

    it("выбор картинки сначала сохраняет текст", async () => {
      const user = await openEdited("draft");
      await user.click(screen.getByRole("button", { name: /карточк/i }));
      expect(calls).toEqual(["save", "card"]);
      expect(await screen.findByLabelText("Текст поста")).toHaveValue("Новый текст");
    });

    it("снятие с публикации не теряет текст", async () => {
      const user = await openEdited("scheduled");
      await user.click(screen.getByRole("button", { name: "Снять с публикации" }));
      expect(calls).toEqual(["cancel", "save"]);
      expect(await screen.findByText("Публикация отменена.")).toBeInTheDocument();
      expect(screen.getByLabelText("Текст поста")).toHaveValue("Новый текст");
    });

    it("после правки запланированного поста говорит, что он снят с расписания", async () => {
      const user = await openEdited("scheduled");
      await user.click(screen.getByRole("button", { name: "Сохранить" }));
      expect(await screen.findByText(/снят с расписания/)).toBeInTheDocument();
    });

    it("«К плану» переспрашивает", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      const user = await openEdited("draft");
      await user.click(screen.getByRole("button", { name: "К плану" }));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(pushMock).not.toHaveBeenCalled();
      confirm.mockRestore();
    });
  });
});

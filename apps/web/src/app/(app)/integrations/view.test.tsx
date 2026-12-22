import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { IntegrationsView, webhookState } from "./view";

const { access } = vi.hoisted(() => ({ access: { owner: true, demo: false } }));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ me: { demo: access.demo }, isOwner: access.owner }),
}));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), PUT: vi.fn(), POST: vi.fn(), DELETE: vi.fn() },
}));

const config: Schemas["WebhookOut"] = {
  id: "webhook-id",
  url: "https://example.com/lead",
  events: ["lead.created"],
  is_active: false,
  consecutive_failures: 0,
  last_delivery_at: null,
  last_success: null,
};

function mount() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <IntegrationsView />
    </SWRConfig>,
  );
}

function ok(data?: unknown, status = 200) {
  return { data, response: new Response(null, { status }) } as never;
}

describe("Интеграции", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    access.owner = true;
    access.demo = false;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    vi.mocked(api.GET).mockImplementation(async (path) =>
      ok(path === "/integrations/webhook" ? { webhook: null } : []),
    );
  });

  it("сохраняет адрес и выбранные события, показывает секрет один раз", async () => {
    const user = userEvent.setup();
    const secret = globalThis.crypto.randomUUID();
    vi.mocked(api.PUT).mockResolvedValue(ok({ webhook: config, secret }));
    const view = mount();

    await user.type(await screen.findByLabelText("Адрес вебхука"), config.url);
    await user.click(screen.getByLabelText("Изменение статуса"));
    await user.click(screen.getByLabelText("Вебхук включён"));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(api.PUT).toHaveBeenCalledWith("/integrations/webhook", {
      body: { url: config.url, events: config.events, is_active: false },
    });
    expect(await screen.findByText(secret)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Копировать" }));
    expect(await navigator.clipboard.readText()).toBe(secret);
    await user.click(screen.getByRole("button", { name: "Скрыть секрет" }));
    expect(screen.queryByText(secret)).toBeNull();

    view.unmount();
    vi.mocked(api.GET).mockImplementation(async (path) =>
      ok(path === "/integrations/webhook" ? { webhook: config } : []),
    );
    mount();
    expect(await screen.findByLabelText("Адрес вебхука")).toHaveValue(config.url);
    expect(screen.queryByText(secret)).toBeNull();
  });

  it("показывает итог проверки и строки журнала", async () => {
    const user = userEvent.setup();
    const failed = { status_code: 503, success: false, failure: "webhook_http_error" };
    vi.mocked(api.GET).mockImplementation(async (path) =>
      ok(
        path === "/integrations/webhook"
          ? { webhook: config }
          : [
              {
                ...failed,
                id: "delivery-1",
                event: "lead.status_changed",
                created_at: "2026-12-21T10:30:00Z",
              },
            ],
      ),
    );
    vi.mocked(api.POST).mockResolvedValue(ok({ status_code: 204, success: true, failure: null }));
    mount();

    const journal = await screen.findByRole("list", { name: "Журнал доставок" });
    expect(within(journal).getByText("Изменение статуса")).toBeVisible();
    expect(within(journal).getByText("Не доставлено, код 503")).toBeVisible();
    expect(within(journal).getByText(/10:30/)).toHaveAttribute("dateTime", "2026-12-21T10:30:00Z");
    await user.click(await screen.findByRole("button", { name: "Отправить проверку" }));
    expect(api.POST).toHaveBeenCalledWith("/integrations/webhook/test");
    expect(await screen.findByText("Доставлено, код 204")).toBeVisible();
  });

  it("просит подтверждение перед выпуском нового секрета и удалением", async () => {
    const user = userEvent.setup();
    const secret = globalThis.crypto.randomUUID();
    vi.mocked(api.GET).mockImplementation(async (path) =>
      ok(path === "/integrations/webhook" ? { webhook: config } : []),
    );
    vi.mocked(api.POST).mockResolvedValue(ok({ secret }));
    vi.mocked(api.DELETE).mockResolvedValue(ok(undefined, 204));
    mount();

    const rotate = await screen.findByRole("button", { name: "Выпустить новый секрет" });
    await user.click(rotate);
    let dialog = screen.getByRole("dialog", { name: "Выпустить новый секрет?" });
    expect(api.POST).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(rotate).toHaveFocus());

    await user.click(rotate);
    dialog = screen.getByRole("dialog", { name: "Выпустить новый секрет?" });
    await user.click(within(dialog).getByRole("button", { name: "Выпустить" }));
    expect(await screen.findByText(secret)).toBeVisible();
    expect(api.POST).toHaveBeenCalledWith("/integrations/webhook/secret");

    await user.click(screen.getByRole("button", { name: "Удалить вебхук" }));
    dialog = screen.getByRole("dialog", { name: "Удалить вебхук?" });
    expect(api.DELETE).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(screen.getByLabelText("Адрес вебхука")).toHaveValue(""));
    expect(screen.queryByText(secret)).toBeNull();
  });

  it("скрывает раздел для менеджера и объясняет почему", () => {
    access.owner = false;
    mount();
    expect(screen.queryByText("Заявки в вашу CRM")).toBeNull();
    expect(screen.getByText("Интеграции настраивает владелец магазина")).toBeInTheDocument();
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("в демо показывает форму только для чтения", async () => {
    access.demo = true;
    mount();
    expect(await screen.findByLabelText("Адрес вебхука")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();
  });

  it("называет состояние вебхука простыми словами", () => {
    const base = {
      id: "w",
      url: "https://crm.example/hook",
      events: ["lead.created" as const],
      is_active: true,
      consecutive_failures: 0,
      last_delivery_at: null,
      last_success: null,
    };
    expect(webhookState(null).text).toBe("Не настроен");
    expect(webhookState({ ...base, is_active: false }).text).toBe("Выключен");
    expect(webhookState(base).text).toBe("Сохранён, доставок ещё не было");
    expect(webhookState({ ...base, last_success: false, consecutive_failures: 3 })).toEqual({
      tone: "error",
      text: "Не доставляется: 3 раза подряд",
    });
    expect(
      webhookState({ ...base, last_success: true, last_delivery_at: "2026-12-21T10:30:00Z" }).tone,
    ).toBe("ok");
  });
});

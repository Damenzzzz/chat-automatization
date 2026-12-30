import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { WidgetLook, lookOf } from "./widget-look";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), PATCH: vi.fn() } }));

const BASE: Schemas["WidgetConfig"] = {
  title: "Цветы Пион",
  color: "#006c82",
  side: "right",
  invite: "",
  invite_delay: 20,
  language: "auto",
  online: false,
  service: false,
  texts: {
    ru: { greeting: "Здравствуйте!", starters: ["Есть розы?"] },
    kk: { greeting: "Сәлеметсіз бе!", starters: ["Раушан бар ма?"] },
  },
};

const channel = {
  id: "c1",
  type: "web",
  name: null,
  status: "active",
  paused: false,
  last_error: null,
  domain: "pion.kz",
  widget: null,
} as unknown as Schemas["ChannelOut"];

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never;

describe("WidgetLook", () => {
  const refresh = vi.fn(async () => undefined);

  beforeEach(() => {
    refresh.mockClear();
    vi.mocked(api.GET).mockResolvedValue(ok(BASE));
    vi.mocked(api.PATCH).mockReset().mockResolvedValue(ok({}));
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  });

  async function open() {
    const user = userEvent.setup();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <WidgetLook channel={channel} refresh={refresh} />
      </SWRConfig>,
    );
    await user.click(screen.getByRole("button", { name: "Оформить чат" }));
    await screen.findByLabelText("Заголовок");
    return user;
  }

  it("сохраняет свои вопросы и возвращает пустые поля к значениям по умолчанию", async () => {
    const user = await open();
    await user.click(screen.getByRole("button", { name: "Жёлтый" }));
    await user.selectOptions(screen.getByLabelText("Вопросы-подсказки"), "own");
    const own = screen.getByLabelText("Свои вопросы");
    expect(own).toHaveValue("Есть розы?");
    await user.type(own, "{enter}{enter}Где вы?");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(api.PATCH).toHaveBeenCalledWith("/channels/{channel_id}", {
      params: { path: { channel_id: "c1" } },
      body: {
        widget: {
          title: null,
          greeting: null,
          color: "#ffc93c",
          side: "right",
          language: "auto",
          invite: null,
          invite_delay: 20,
          starters: ["Есть розы?", "Где вы?"],
        },
      },
    });
    expect(screen.queryByLabelText("Заголовок")).toBeNull();
  });

  it("не сохраняет больше четырёх вопросов", async () => {
    const user = await open();
    await user.selectOptions(screen.getByLabelText("Вопросы-подсказки"), "own");
    await user.type(screen.getByLabelText("Свои вопросы"), "{enter}2{enter}3{enter}4{enter}5");
    expect(screen.getByText("Оставьте не больше четырёх вопросов")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(api.PATCH).not.toHaveBeenCalled();
  });

  it("предпросмотр берёт подставленное сервером там, где магазин ничего не написал", () => {
    const look = lookOf(
      {
        title: " ",
        greeting: "Привет!",
        color: "#c2255c",
        side: "left",
        language: "kk",
        invite: "",
        delay: "20",
        own: false,
        starters: "",
      },
      BASE,
    );
    expect(look.title).toBe("Цветы Пион");
    expect(look.texts.kk).toEqual({ greeting: "Привет!", starters: ["Раушан бар ма?"] });
    expect(look.online).toBe(true);
  });
});

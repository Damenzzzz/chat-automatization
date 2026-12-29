import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SOURCE = readFileSync(resolve(process.cwd(), "public/widget.js"), "utf8");
const API = "https://api.test";

const CONFIG = {
  title: "Цветы Пион",
  color: "#0a7d5a",
  side: "right",
  invite: "",
  invite_delay: 20,
  language: "ru",
  online: true,
  texts: {
    ru: { greeting: "Здравствуйте от пионов!", starters: ["Есть розы?", "Как оплатить?"] },
    kk: { greeting: "Сәлеметсіз бе!", starters: ["Раушан бар ма?"] },
  },
};

type Sent = { id: string; text?: string; payload?: string; page?: { url: string; title: string } };

let config: typeof CONFIG | null;
let sent: Sent[];
let push: (text: string, id?: string, cards?: unknown[]) => void;
let failing: boolean;

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

function mount(attributes: Record<string, string> = {}) {
  const script = document.createElement("script");
  script.dataset.key = "pub";
  script.dataset.api = API;
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
  Object.defineProperty(document, "currentScript", { configurable: true, value: script });
  new Function(SOURCE)();
  const host = document.getElementById("satushy-widget");
  if (!host?.shadowRoot) throw new Error("виджет не появился");
  return host.shadowRoot;
}

const get = <T extends HTMLElement>(root: ShadowRoot, selector: string) =>
  root.querySelector<T>(selector)!;
const bubbles = (root: ShadowRoot) =>
  [...root.querySelectorAll<HTMLElement>(".bubble")].map((bubble) => {
    const copy = bubble.cloneNode(true) as HTMLElement;
    copy.querySelector("time")?.remove();
    return copy.textContent;
  });

function write(root: ShadowRoot, text: string) {
  const input = get<HTMLTextAreaElement>(root, "textarea");
  input.value = text;
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
}

describe("widget.js", () => {
  beforeEach(() => {
    document.body.innerHTML = "<h1>Букет  «Нежность»</h1>";
    document.documentElement.lang = "ru";
    localStorage.clear();
    sessionStorage.clear();
    config = structuredClone(CONFIG);
    sent = [];
    failing = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/config")) return config ? json(config) : json({}, 500);
        if (url.endsWith("/session")) return json({ session: "a.b" });
        if (url.endsWith("/messages")) {
          if (failing) return json({}, 500);
          sent.push(JSON.parse(String(init?.body)) as Sent);
          return json({ accepted: true }, 202);
        }
        const stream = new ReadableStream({
          start(controller) {
            push = (text, id = "1000-0", cards = []) =>
              controller.enqueue(
                new TextEncoder().encode(
                  `id: ${id}\nevent: message\ndata: ${JSON.stringify({ text, cards })}\n\n`,
                ),
              );
          },
        });
        return new Response(stream);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    document.getElementById("satushy-widget")?.remove();
  });

  async function opened(attributes?: Record<string, string>) {
    const root = mount(attributes);
    await vi.waitFor(() => expect(get(root, ".title").textContent).toBe(config?.title));
    get(root, ".launcher").click();
    return root;
  }

  it("встречает приветствием и готовыми вопросами, а после первого сообщения их убирает", async () => {
    const root = await opened();
    expect(bubbles(root)).toEqual(["Здравствуйте от пионов!"]);
    expect([...root.querySelectorAll(".starter")].map((item) => item.textContent)).toEqual([
      "Есть розы?",
      "Как оплатить?",
    ]);

    get(root, ".starter").click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].text).toBe("Есть розы?");
    expect(bubbles(root)).toEqual(["Здравствуйте от пионов!", "Есть розы?"]);
    expect(root.querySelector(".starter")).toBeNull();
  });

  it("передаёт открытую страницу без параметров адреса", async () => {
    history.replaceState(null, "", "/bouquet?utm_source=ads#top");
    const root = await opened();
    write(root, "Сколько стоит?");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].page).toEqual({
      url: `${location.origin}/bouquet`,
      title: "Букет «Нежность»",
    });
  });

  it("делает ссылки и телефоны нажимаемыми, а чужую разметку оставляет текстом", async () => {
    const root = await opened();
    write(root, "Привет");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.waitFor(() => expect(push).toBeTypeOf("function"));
    push(
      '<img src=x onerror="alert(1)"> https://pion.kz/a, тел. 8 701 555 00 11 javascript:alert(1)',
    );
    await vi.waitFor(() => expect(bubbles(root)).toHaveLength(3));
    expect(root.querySelector(".bubble img")).toBeNull();
    expect(
      [...root.querySelectorAll<HTMLAnchorElement>(".bubble a")].map((link) => link.href),
    ).toEqual(["https://pion.kz/a", "tel:+77015550011"]);
  });

  it("считает непрочитанные в свёрнутом чате и не показывает одно событие дважды", async () => {
    const root = await opened();
    write(root, "Привет");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    get(root, "[aria-label='Закрыть чат']").click();
    push("Ответ менеджера", "2000-0");
    push("Ответ менеджера", "2000-0");
    await vi.waitFor(() => expect(get(root, ".badge").textContent).toBe("1"));
    expect(get(root, ".launcher").getAttribute("aria-label")).toContain("1");
    get(root, ".launcher").click();
    expect(get(root, ".badge").hidden).toBe(true);
    expect(bubbles(root).filter((text) => text === "Ответ менеджера")).toHaveLength(1);
  });

  it("не затирает сообщения из другой вкладки", async () => {
    const root = await opened();
    write(root, "Из первой");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const stored = JSON.parse(localStorage.getItem("satushy:pub")!);
    stored.messages.push({ id: "tab2", role: "customer", text: "Из второй", at: Date.now() + 1 });
    localStorage.setItem("satushy:pub", JSON.stringify(stored));

    write(root, "Ещё раз из первой");
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    const saved = JSON.parse(localStorage.getItem("satushy:pub")!).messages;
    expect(saved.map((message: { text: string }) => message.text).sort()).toEqual(
      ["Ещё раз из первой", "Из второй", "Из первой"].sort(),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: "satushy:pub" }));
    expect(bubbles(root)).toContain("Из второй");
  });

  it("начинает заново только после подтверждения", async () => {
    const root = await opened();
    write(root, "Привет");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    get(root, "[aria-label='Начать заново']").click();
    expect(bubbles(root)).toHaveLength(2);
    get(root, ".solid").click();
    expect(bubbles(root)).toEqual(["Здравствуйте от пионов!"]);
    expect(JSON.parse(localStorage.getItem("satushy:pub")!).session).toBeNull();
  });

  it("предлагает повторить неудачную отправку", async () => {
    const root = await opened();
    failing = true;
    write(root, "Привет");
    await vi.waitFor(() => expect(root.querySelector(".retry")).not.toBeNull());
    failing = false;
    get(root, ".retry").click();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(root.querySelector(".failure")).toBeNull();
  });

  it("говорит по-казахски, если сайт на казахском", async () => {
    document.documentElement.lang = "kk-KZ";
    config!.language = "auto";
    const root = await opened();
    expect(bubbles(root)).toEqual(["Сәлеметсіз бе!"]);
    expect(get<HTMLTextAreaElement>(root, "textarea").placeholder).toBe("Хабарлама жазыңыз…");
  });

  it("честно пишет, что отвечает менеджер, и не показывает «печатает»", async () => {
    config!.online = false;
    const root = await opened();
    await vi.waitFor(() => expect(root.querySelector(".note")?.textContent).toMatch(/менеджер/));
    write(root, "Привет");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(get(root, ".typing").hidden).toBe(true);
  });

  it("работает без настроек и слушается старых data-атрибутов", async () => {
    config = null;
    const root = mount({ "data-color": "#fc0", "data-title": "Мой чат" });
    expect(get(root, ".title").textContent).toBe("Мой чат");
    const host = document.getElementById("satushy-widget")!;
    expect(host.style.getPropertyValue("--accent")).toBe("#ffcc00");
    expect(host.style.getPropertyValue("--on-accent")).toBe("#14213d");
    get(root, ".launcher").click();
    write(root, "Привет");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
  });

  it("зовёт в чат один раз за визит", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    config!.invite = "Помочь с выбором?";
    config!.invite_delay = 5;
    const root = mount();
    await vi.waitFor(() => expect(get(root, ".invite-open").textContent).toBe("Помочь с выбором?"));
    expect(get(root, ".invite").hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(5100);
    expect(get(root, ".invite").hidden).toBe(false);
    get(root, ".invite-close").click();

    document.getElementById("satushy-widget")!.remove();
    const again = mount();
    await vi.advanceTimersByTimeAsync(6000);
    expect(get(again, ".invite").hidden).toBe(true);
  });

  it("в предпросмотре ничего не отправляет и меняется по сообщению кабинета", () => {
    const root = mount({ "data-preview": JSON.stringify(CONFIG) });
    expect(get(root, ".panel").hidden).toBe(false);
    write(root, "Привет");
    window.dispatchEvent(
      new MessageEvent("message", {
        source: window,
        data: { satushyPreview: { ...CONFIG, title: "Новое имя" } },
      }),
    );
    expect(get(root, ".title").textContent).toBe("Новое имя");
    expect(fetch).not.toHaveBeenCalled();
    expect(localStorage.getItem("satushy:pub")).toBeNull();
  });
});

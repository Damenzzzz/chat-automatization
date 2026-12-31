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
  service: false,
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
let forms: { path: string; body: Record<string, unknown> }[];
let answer: () => Response;
let photos: FormData[];
let photoStatus: number;

const PRODUCT = {
  title: "Розовые пионы",
  caption: "Розовые пионы\n32 000 ₸",
  image_url: "https://cdn.pion.kz/1.jpg",
  product_id: "p-1",
  price: 32000,
  stock: 5,
  buttons: [{ title: "Заказать", payload: "order:ru:PN-1" }],
};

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

const PHOTO = new File(["jpeg"], "IMG_1.jpg", { type: "image/jpeg" });

function attach(root: ShadowRoot, file: File) {
  const picker = get<HTMLInputElement>(root, "input[type=file]");
  Object.defineProperty(picker, "files", { configurable: true, value: [file] });
  Object.defineProperty(picker, "value", { configurable: true, writable: true, value: "" });
  picker.dispatchEvent(new Event("change"));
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
    forms = [];
    photos = [];
    photoStatus = 202;
    URL.createObjectURL = vi.fn(() => "blob:photo");
    answer = () => json({ number: "1a2b3c4d", total_kzt: 64000, repeated: false }, 201);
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
        if (url.endsWith("/photos")) {
          expect(init?.headers).not.toHaveProperty("Content-Type");
          photos.push(init?.body as FormData);
          return json({}, photoStatus);
        }
        if (/\/(orders|contact|rating)$/.test(url)) {
          forms.push({
            path: url.split("/").pop()!,
            body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          });
          return answer();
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

  it("не разрывает сумму между строками", async () => {
    const root = await opened();
    write(root, "Привет");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.waitFor(() => expect(push).toBeTypeOf("function"));
    push("Букет за 1 018 500 ₸, лента 500 ₸, осталось 4 шт.");
    await vi.waitFor(() =>
      expect(bubbles(root)).toContain(
        "Букет за 1\u00a0018\u00a0500\u00a0₸, лента 500\u00a0₸, осталось 4 шт.",
      ),
    );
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

  const text = (root: ShadowRoot, selector: string) =>
    get(root, selector).textContent!.replace(/\s/g, " ");
  const fill = (root: ShadowRoot, name: string, value: string) => {
    const field = get<HTMLInputElement>(root, `#sheet-${name}`);
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = (root: ShadowRoot) =>
    get(root, ".sheet").dispatchEvent(new Event("submit", { cancelable: true }));

  async function answered(cards: unknown[] = [PRODUCT]) {
    const root = await opened();
    write(root, "Есть пионы?");
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await vi.waitFor(() => expect(push).toBeTypeOf("function"));
    push("Да, есть.", `${Date.now()}-0`, cards);
    await vi.waitFor(() => expect(bubbles(root)).toContain("Да, есть."));
    return root;
  }

  it("своё фото магазина берёт из API, а чужие пути не открывает", async () => {
    const root = await answered([
      { ...PRODUCT, image_url: "products/p-1/photo?v=abc" },
      { ...PRODUCT, product_id: "p-2", image_url: "products/../../auth/logout" },
    ]);
    const images = [...root.querySelectorAll<HTMLImageElement>(".product img")];
    expect(images.map((image) => image.src)).toEqual([
      `${API}/widget/pub/products/p-1/photo?v=abc`,
    ]);
  });

  it("показывает товары карточками и после перезагрузки страницы", async () => {
    const root = await answered([
      PRODUCT,
      { ...PRODUCT, title: "Гортензия", product_id: "p-2", stock: 0, image_url: "http://a.kz/1" },
      { ...PRODUCT, title: "Декор", product_id: "p-3", stock: null, price: null, image_url: null },
    ]);
    const check = (view: ShadowRoot) => {
      const cards = [...view.querySelectorAll<HTMLElement>(".product")];
      expect(cards.map((card) => card.querySelector(".stock")!.textContent)).toEqual([
        "В наличии: 5 шт.",
        "Нет в наличии",
        "Наличие уточнит менеджер",
      ]);
      expect(cards.map((card) => card.querySelectorAll("img, button").length)).toEqual([2, 0, 1]);
      expect(cards[2].querySelector(".price")!.textContent).toBe("Цену назовёт менеджер");
    };
    check(root);
    document.getElementById("satushy-widget")!.remove();
    check(await opened());
  });

  it("оформляет заказ с карточки: сумма, номер заявки и фокус", async () => {
    const root = await answered();
    get(root, ".product .action").click();
    expect(root.activeElement).toBe(get(root, "#sheet-name"));
    expect(get(root, ".form").hidden).toBe(true);
    fill(root, "name", "Айгуль");
    fill(root, "phone", "8 701 123 45 67");
    fill(root, "qty", "2");
    fill(root, "comment", "К 18:00");
    expect(text(root, ".total")).toBe("Итого: 64 000 ₸");
    submit(root);
    await vi.waitFor(() => expect(get(root, ".sheet").hidden).toBe(true));
    expect(forms[0]).toEqual({
      path: "orders",
      body: {
        id: expect.stringMatching(/^[0-9a-f]{32}$/),
        product_id: "p-1",
        price: 32000,
        qty: 2,
        name: "Айгуль",
        phone: "8 701 123 45 67",
        comment: "К 18:00",
      },
    });
    expect(text(root, ".done")).toContain("Заявка №1a2b3c4d принята.");
    expect(text(root, ".done")).toContain("Розовые пионы × 2, 64 000 ₸");
    expect(root.activeElement).toBe(get(root, ".log"));
    expect(localStorage.getItem("satushy:pub")).not.toContain("701 123");
  });

  it("не отправляет заказ с плохим телефоном и показывает, где ошибка", async () => {
    const root = await answered();
    get(root, ".product .action").click();
    fill(root, "phone", "123");
    submit(root);
    expect(forms).toEqual([]);
    expect(text(root, ".error")).toMatch(/Проверьте телефон/);
    expect(root.activeElement).toBe(get(root, "#sheet-phone"));
    expect(get(root, "#sheet-phone").getAttribute("aria-invalid")).toBe("true");
  });

  it("повторяет неудачный заказ с тем же номером, а изменённый — с новым", async () => {
    const root = await answered();
    get(root, ".product .action").click();
    fill(root, "phone", "87011234567");
    answer = () => json({}, 500);
    for (const qty of ["1", "1", "2"]) {
      fill(root, "qty", qty);
      const before = forms.length;
      submit(root);
      await vi.waitFor(() => expect(forms).toHaveLength(before + 1));
      await vi.waitFor(() => expect(text(root, ".error")).toMatch(/Не удалось/));
      await vi.waitFor(() =>
        expect(get<HTMLButtonElement>(root, ".sheet .solid").disabled).toBe(false),
      );
    }
    const ids = forms.map((form) => form.body.id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it("предупреждает о новой цене и остатке до отправки", async () => {
    const root = await answered();
    get(root, ".product .action").click();
    fill(root, "phone", "87011234567");
    answer = () => json({ detail: "price_changed", price: 35000 }, 409);
    submit(root);
    await vi.waitFor(() => expect(text(root, ".error")).toMatch(/теперь 35 000 ₸/));
    expect(text(root, ".total")).toBe("Итого: 35 000 ₸");
    expect(text(root, ".product .price")).toBe("35 000 ₸");
    fill(root, "qty", "9");
    submit(root);
    expect(forms).toHaveLength(1);
    expect(text(root, ".error")).toMatch(/только 5 шт/);
  });

  it("закрывает форму по Esc и возвращает фокус на кнопку карточки", async () => {
    const root = await answered();
    const order = get(root, ".product .action");
    order.click();
    get(root, "#sheet-name").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(get(root, ".sheet").hidden).toBe(true);
    expect(get(root, ".panel").hidden).toBe(false);
    expect(root.activeElement).toBe(order);
  });

  it("для услуг предлагает заявку без остатка и количества", async () => {
    config!.service = true;
    const root = await answered([{ ...PRODUCT, stock: null }]);
    expect(root.querySelector(".stock")).toBeNull();
    expect(get(root, ".product .action").textContent).toBe("Оставить заявку");
    get(root, ".product .action").click();
    expect(get(root, ".field.qty").hidden).toBe(true);
  });

  it("пока бот не отвечает, предлагает оставить телефон — один раз", async () => {
    config!.online = false;
    const root = await opened();
    await vi.waitFor(() => expect(root.querySelector(".tail .starter")).not.toBeNull());
    get(root, ".tail .starter").click();
    expect(get(root, ".field.qty").hidden).toBe(true);
    fill(root, "phone", "87011234567");
    answer = () => json({ accepted: true }, 201);
    submit(root);
    await vi.waitFor(() => expect(text(root, ".done")).toMatch(/Телефон передан менеджеру/));
    expect(forms[0].path).toBe("contact");
    expect(forms[0].body).not.toHaveProperty("product_id");
    expect(root.querySelector(".tail .starter")).toBeNull();
    expect(root.querySelector(".tail .row")).toBeNull();
  });

  it("после заказа один раз спрашивает, помог ли ответ", async () => {
    const root = await answered();
    get(root, ".product .action").click();
    fill(root, "phone", "87011234567");
    submit(root);
    await vi.waitFor(() => expect(text(root, ".tail")).toMatch(/Помог ли ответ/));
    answer = () => json({ accepted: true });
    get(root, ".tail .plain").click();
    await vi.waitFor(() => expect(text(root, ".tail")).toBe("Спасибо за ответ!"));
    expect(forms.at(-1)).toEqual({ path: "rating", body: { helpful: true } });
    document.getElementById("satushy-widget")!.remove();
    expect((await opened()).querySelector(".tail")).toBeNull();
  });

  it("спрашивает после трёх минут тишины и двух ответов, а новый вопрос его убирает", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"], shouldAdvanceTime: true });
    const root = await answered([]);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(root.querySelector(".tail")).toBeNull();
    push("И розы есть.", `${Date.now()}-0`);
    await vi.waitFor(() => expect(bubbles(root)).toContain("И розы есть."));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(root.querySelector(".tail")).toBeNull();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(text(root, ".tail")).toMatch(/Помог ли ответ/);

    write(root, "Ещё вопрос");
    expect(root.querySelector(".tail")).toBeNull();
    push("Ответ.", `${Date.now()}-0`);
    await vi.waitFor(() => expect(bubbles(root)).toContain("Ответ."));
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(root.querySelector(".tail")).toBeNull();
  });

  it("отправляет фото вместе с подписью и показывает его в переписке", async () => {
    const root = mount();
    await vi.waitFor(() => expect(get(root, ".launcher")).toBeTruthy());
    attach(root, PHOTO);
    expect(get(root, ".draft").hidden).toBe(false);
    write(root, "Есть такой букет?");
    await vi.waitFor(() => expect(photos).toHaveLength(1));
    expect(photos[0]!.get("text")).toBe("Есть такой букет?");
    expect(photos[0]!.get("id")).toMatch(/^[a-f0-9]{32}$/);
    expect(photos[0]!.get("file")).toBeInstanceOf(File);
    expect(sent).toHaveLength(0);
    expect(get(root, ".draft").hidden).toBe(true);
    expect(get<HTMLImageElement>(root, ".bubble img").alt).toBe("Фото");
    expect(bubbles(root).at(-1)).toContain("Есть такой букет?");
  });

  it("после загрузки картинки остаётся внизу, но не сдвигает того, кто листает выше", async () => {
    const root = mount();
    await vi.waitFor(() => expect(get(root, ".launcher")).toBeTruthy());
    attach(root, PHOTO);
    write(root, "Есть такой?");
    const log = get(root, ".log");
    let height = 900;
    Object.defineProperty(log, "scrollHeight", { get: () => height });
    Object.defineProperty(log, "clientHeight", { value: 400 });
    get(root, ".bubble img").dispatchEvent(new Event("load"));
    expect(log.scrollTop).toBe(900);

    log.scrollTop = 100;
    log.dispatchEvent(new Event("scroll"));
    height = 1200;
    get(root, ".bubble img").dispatchEvent(new Event("load"));
    expect(log.scrollTop).toBe(100);
  });

  it("берёт картинку из буфера, а текст вставляет как обычно", async () => {
    const root = mount();
    await vi.waitFor(() => expect(get(root, ".launcher")).toBeTruthy());
    const paste = (files: File[]) => {
      const event = new Event("paste", { cancelable: true });
      Object.assign(event, { clipboardData: { files } });
      get(root, "textarea").dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(paste([])).toBe(false);
    expect(get(root, ".draft").hidden).toBe(true);
    expect(paste([PHOTO])).toBe(true);
    get(root, ".draft button").click();
    expect(get(root, ".draft").hidden).toBe(true);
    paste([PHOTO]);
    write(root, "");
    await vi.waitFor(() => expect(photos).toHaveLength(1));
    expect(photos[0]!.get("text")).toBe("");
  });

  it("объясняет, что файл не подошёл, и не предлагает повтор", async () => {
    photoStatus = 415;
    const root = mount();
    await vi.waitFor(() => expect(get(root, ".launcher")).toBeTruthy());
    attach(root, PHOTO);
    write(root, "");
    await vi.waitFor(() => expect(get(root, ".failure").textContent).toContain("JPEG, PNG"));
    expect(root.querySelector(".failure .retry")).toBeNull();
  });

  it("после перезагрузки помнит, что было фото, но не хранит сам снимок", async () => {
    const root = mount();
    await vi.waitFor(() => expect(get(root, ".launcher")).toBeTruthy());
    attach(root, PHOTO);
    write(root, "");
    await vi.waitFor(() => expect(photos).toHaveLength(1));
    expect(JSON.stringify(localStorage)).not.toContain("blob:");
    document.getElementById("satushy-widget")!.remove();
    const again = mount();
    await vi.waitFor(() => expect(bubbles(again).join()).toContain("Фото"));
    expect(again.querySelector(".bubble img")).toBeNull();
  });
});

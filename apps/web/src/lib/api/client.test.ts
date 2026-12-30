import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch, refreshSession } from "./client";

const fetchMock = vi.fn();
const assign = vi.fn();

function answer(status: number) {
  return new Response(null, { status });
}

/** Ответы по адресу: каждый следующий вызов берёт следующий статус, последний повторяется. */
function serve(statuses: Record<string, (number | "offline")[]>) {
  fetchMock.mockImplementation(async (input: string | Request) => {
    const path = typeof input === "string" ? input : new URL(input.url).pathname;
    const queue = statuses[path];
    const status = queue.length > 1 ? queue.shift()! : queue[0];
    if (status === "offline") throw new TypeError("Failed to fetch");
    return answer(status);
  });
}

const shop = () => new Request("http://localhost/api/shop");
const refreshes = () => fetchMock.mock.calls.filter(([input]) => input === "/auth/refresh").length;

beforeEach(() => {
  fetchMock.mockReset();
  assign.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("location", {
    pathname: "/leads",
    search: "?id=l1",
    set href(value: string) {
      assign(value);
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "locks");
});

describe("apiFetch", () => {
  it("после 401 обновляет сессию и повторяет запрос", async () => {
    serve({ "/api/shop": [401, 200], "/auth/refresh": [204] });
    expect((await apiFetch(shop())).status).toBe(200);
    expect(assign).not.toHaveBeenCalled();
  });

  it("ведёт на вход и объясняет почему, когда сессии больше нет", async () => {
    serve({ "/api/shop": [401], "/auth/refresh": [401] });
    await apiFetch(shop());
    expect(assign).toHaveBeenCalledWith("/login?expired=1&next=%2Fleads%3Fid%3Dl1");
  });

  it.each([503, 429, "offline"] as const)(
    "не выгоняет из кабинета, если обновить сессию не вышло: %s",
    async (status) => {
      serve({ "/api/shop": [401], "/auth/refresh": [status] });
      await expect(apiFetch(shop())).rejects.toThrow(TypeError);
      expect(assign).not.toHaveBeenCalled();
    },
  );

  it("на два запроса сразу обновляет сессию один раз", async () => {
    serve({ "/api/shop": [401, 401, 200], "/auth/refresh": [204] });
    await Promise.all([apiFetch(shop()), apiFetch(shop())]);
    expect(refreshes()).toBe(1);
  });
});

describe("refreshSession", () => {
  it("ждёт своей очереди, пока сессию обновляет другая вкладка", async () => {
    let free = () => {};
    const other = new Promise<void>((resolve) => (free = resolve));
    const request = vi.fn(async (_name: string, run: () => Promise<unknown>) => {
      await other;
      return run();
    });
    Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
    serve({ "/auth/refresh": [204] });

    const result = refreshSession();
    await Promise.resolve();
    expect(refreshes()).toBe(0);
    free();
    await expect(result).resolves.toBe("ok");
    expect(request).toHaveBeenCalledWith("satushy:refresh", expect.any(Function));
  });
});

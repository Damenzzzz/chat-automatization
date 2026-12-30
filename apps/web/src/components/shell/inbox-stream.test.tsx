import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { InboxStream } from "./inbox-stream";

const { mutateMock } = vi.hoisted(() => ({
  mutateMock: vi.fn(),
}));

vi.mock("swr", () => ({
  useSWRConfig: () => ({ mutate: mutateMock }),
}));

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
  },
}));

class MockEventSource {
  static instances: MockEventSource[] = [];
  listeners = new Map<string, ((event: Event) => void)[]>();
  onerror: (() => void) | null = null;
  closed = false;

  constructor(public readonly url: string) {
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, data?: unknown) {
    const event =
      type === "change"
        ? new MessageEvent("change", { data: JSON.stringify(data) })
        : new Event(type);
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  close() {
    this.closed = true;
  }
}

describe("InboxStream", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    vi.useFakeTimers();
    MockEventSource.instances = [];
    mutateMock.mockReset();
    getMock.mockReset();
    getMock.mockResolvedValue({ data: {}, response: new Response(null, { status: 200 }) } as never);
    vi.stubGlobal("EventSource", MockEventSource);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("не переподключается при скрытой вкладке и возобновляет поток при возврате", async () => {
    render(<InboxStream shop="shop-1" />);
    expect(MockEventSource.instances).toHaveLength(1);

    // Скрываем вкладку и имитируем обрыв потока
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => {
      MockEventSource.instances[0].onerror?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(getMock).not.toHaveBeenCalled();
    expect(MockEventSource.instances).toHaveLength(1);

    // Возвращаемся на вкладку — проверяем сессию и переподключаемся
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(2);
  });

  it("увеличивает паузу при повторных ошибках и не сбрасывает диалоги без изменений", async () => {
    render(<InboxStream shop="shop-1" />);

    // Событие только по заявкам не должно сбрасывать ключи /conversations?
    act(() => {
      MockEventSource.instances[0].emit("change", { leads: true, conversations: [] });
    });
    expect(mutateMock).toHaveBeenCalledTimes(1);
    const leadsFilter = mutateMock.mock.calls[0][0] as (key: unknown) => boolean;
    expect(leadsFilter("/leads?status=new")).toBe(true);
    expect(leadsFilter("/conversations?counts")).toBe(false);
    expect(leadsFilter("/chains/steps?status=needs_owner")).toBe(true);
    expect(leadsFilter("/chains")).toBe(true);

    // Первая ошибка -> пауза 3 с, вторая -> пауза 6 с
    act(() => {
      MockEventSource.instances[0].onerror?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2999);
    });
    expect(getMock).toHaveBeenCalledTimes(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(getMock).toHaveBeenCalledTimes(1);
    expect(MockEventSource.instances).toHaveLength(2);

    act(() => {
      MockEventSource.instances[1].onerror?.();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(getMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(MockEventSource.instances).toHaveLength(3);
  });

  it("вместе с диалогами обновляет цепочки и их шаги", () => {
    render(<InboxStream shop="shop-1" />);
    act(() => {
      MockEventSource.instances[0].emit("change", { leads: false, conversations: ["c-1"] });
    });
    const filter = mutateMock.mock.calls[0][0] as (key: unknown) => boolean;
    expect(filter("/conversations/c-1")).toBe(true);
    expect(filter("/chains/steps?status=&chain=&offset=0")).toBe(true);
    expect(filter("/products?q=&all")).toBe(false);
  });

  describe("в нескольких вкладках", () => {
    let queue: { name: string; next: () => void }[];
    let held: Set<string>;

    /** Одна блокировка на всех, как в браузере: следующий в очереди получает её после ухода. */
    function request(
      name: string,
      options: { ifAvailable?: boolean; signal?: AbortSignal },
      run: (lock: object | null) => Promise<unknown>,
    ) {
      const take = async () => {
        held.add(name);
        try {
          return await run({});
        } finally {
          held.delete(name);
          const first = queue.findIndex((item) => item.name === name);
          if (first >= 0) queue.splice(first, 1)[0].next();
        }
      };
      if (!held.has(name)) return take();
      if (options.ifAvailable) return run(null);
      return new Promise((resolve, reject) => {
        const next = () => resolve(take());
        queue.push({ name, next });
        options.signal?.addEventListener("abort", () => {
          queue = queue.filter((item) => item.next !== next);
          reject(new DOMException("", "AbortError"));
        });
      });
    }

    class Channel {
      static all = new Set<Channel>();
      onmessage: ((event: MessageEvent) => void) | null = null;
      constructor(readonly name: string) {
        Channel.all.add(this);
      }
      postMessage(data: unknown) {
        for (const other of Channel.all)
          if (other !== this && other.name === this.name)
            other.onmessage?.(new MessageEvent("message", { data }));
      }
      close() {
        Channel.all.delete(this);
      }
    }

    const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));

    beforeEach(() => {
      queue = [];
      held = new Set();
      Channel.all.clear();
      Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
      vi.stubGlobal("BroadcastChannel", Channel);
    });

    afterEach(() => void Reflect.deleteProperty(navigator, "locks"));

    it("держит один поток, и события видят обе вкладки", async () => {
      render(<InboxStream shop="shop-1" />);
      render(<InboxStream shop="shop-1" />);
      await settle();
      expect(MockEventSource.instances).toHaveLength(1);
      act(() => MockEventSource.instances[0].emit("change", { leads: true }));
      expect(mutateMock).toHaveBeenCalledTimes(2);
    });

    it("вкладка другого магазина держит свой поток и не получает чужих событий", async () => {
      render(<InboxStream shop="shop-1" />);
      render(<InboxStream shop="shop-2" />);
      await settle();
      expect(MockEventSource.instances).toHaveLength(2);
      act(() => MockEventSource.instances[0].emit("change", { leads: true }));
      expect(mutateMock).toHaveBeenCalledTimes(1);
    });

    it("после закрытия вкладки с потоком его берёт другая и дочитывает пропущенное", async () => {
      const first = render(<InboxStream shop="shop-1" />);
      render(<InboxStream shop="shop-1" />);
      await settle();
      first.unmount();
      await settle();
      expect(MockEventSource.instances[0].closed).toBe(true);
      expect(getMock).toHaveBeenCalledWith("/me");
      expect(MockEventSource.instances).toHaveLength(2);

      act(() => MockEventSource.instances[1].emit("open"));
      const refreshed = (key: string) =>
        mutateMock.mock.calls.some(([filter]) => (filter as (key: string) => boolean)(key));
      expect(refreshed("/conversations/c-1")).toBe(true);
      expect(refreshed("/leads?status=new")).toBe(true);
    });

    it("после обрыва в скрытой вкладке при возврате сначала проверяет сессию", async () => {
      render(<InboxStream shop="shop-1" />);
      await settle();
      act(() => MockEventSource.instances[0].emit("open"));
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      act(() => MockEventSource.instances[0].onerror?.());
      await settle();
      expect(held.size).toBe(0);

      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
      await settle();
      expect(getMock).toHaveBeenCalledWith("/me");
      expect(MockEventSource.instances).toHaveLength(2);
    });
  });
});

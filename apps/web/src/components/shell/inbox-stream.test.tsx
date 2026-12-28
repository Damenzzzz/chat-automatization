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
    render(<InboxStream />);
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
    render(<InboxStream />);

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
    render(<InboxStream />);
    act(() => {
      MockEventSource.instances[0].emit("change", { leads: false, conversations: ["c-1"] });
    });
    const filter = mutateMock.mock.calls[0][0] as (key: unknown) => boolean;
    expect(filter("/conversations/c-1")).toBe(true);
    expect(filter("/chains/steps?status=&chain=&offset=0")).toBe(true);
    expect(filter("/products?q=&all")).toBe(false);
  });
});

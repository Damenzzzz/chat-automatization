import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { FALLBACK_NICHES, useNiches } from "./niches";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
  },
}));

function wrapper({ children }: { children: ReactNode }) {
  return <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
}

describe("useNiches", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
  });

  it("возвращает ниши и их названия после ответа API", async () => {
    const items = [
      { slug: "flowers", title: "Цветы и подарки" },
      { slug: "coffee", title: "Кофейня" },
    ];
    getMock.mockResolvedValue({
      data: items,
      response: new Response(null, { status: 200 }),
    } as never);

    const { result } = renderHook(() => useNiches(), { wrapper });
    expect(result.current.titles).toEqual(FALLBACK_NICHES);

    await waitFor(() => {
      expect(result.current.niches).toEqual(items);
    });
    expect(result.current.titles).toEqual(["Цветы и подарки", "Кофейня"]);
  });

  it("использует запасной список при пустом ответе и ошибке API", async () => {
    getMock.mockResolvedValueOnce({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);

    const emptyHook = renderHook(() => useNiches(), { wrapper });
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(1));
    expect(emptyHook.result.current.niches).toEqual([]);
    expect(emptyHook.result.current.titles).toEqual(FALLBACK_NICHES);

    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    const errorHook = renderHook(() => useNiches(), { wrapper });
    await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));
    expect(errorHook.result.current.niches).toEqual([]);
    expect(errorHook.result.current.titles).toEqual(FALLBACK_NICHES);
  });
});

import useSWR from "swr";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

import { NEEDS_OWNER_KEY } from "./catalog";

const NEEDS_OWNER_LIMIT = 100;

/** Шаги, которые ждут решения владельца: счётчики цепочек и очередь «Сегодня». */
export function useNeedsOwner() {
  return useSWR(NEEDS_OWNER_KEY, () =>
    unwrap(
      api.GET("/chains/steps", {
        params: { query: { status: "needs_owner", limit: NEEDS_OWNER_LIMIT } },
      }),
    ),
  );
}

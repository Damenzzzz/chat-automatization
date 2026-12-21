"use client";

import useSWR from "swr";

import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

export function useWaitingSummary(enabled = true) {
  return useSWR(
    enabled ? "/conversations?counts" : null,
    () => unwrap(api.GET("/conversations", { params: { query: { limit: 1 } } })),
    { refreshInterval: 60_000 },
  );
}

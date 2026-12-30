"use client";

import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import useSWR from "swr";

import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";

type Session = {
  me: Schemas["MeOut"] | undefined;
  shop: Schemas["ShopOut"] | undefined;
  isOwner: boolean;
  isAdmin: boolean;
  error: unknown;
  retry: () => void;
  refresh: () => void;
};

const SessionContext = createContext<Session | null>(null);

const noop = () => () => {};

export function SessionProvider({ children }: { children: ReactNode }) {
  const me = useSWR("/me", () => unwrap(api.GET("/me")));
  const shop = useSWR("/shop", () => unwrap(api.GET("/shop")));
  const meData = me.data;
  return (
    <SessionContext.Provider
      value={{
        me: meData,
        shop: shop.data,
        isOwner: meData?.role === "owner" || meData?.role === "admin",
        isAdmin: meData?.role === "admin",
        // Сбой фонового обновления не убирает экран: на нём может быть недописанная форма.
        error: (me.data ? undefined : me.error) ?? (shop.data ? undefined : shop.error),
        retry: () => {
          void me.mutate();
          void shop.mutate();
        },
        refresh: () => void shop.mutate(),
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  if (!session) throw new Error("useSession вне SessionProvider");
  if (hydrated) return session;
  return { ...session, me: undefined, shop: undefined, isOwner: false, isAdmin: false };
}

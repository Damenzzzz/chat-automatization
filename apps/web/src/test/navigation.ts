import { useSyncExternalStore } from "react";
import { vi } from "vitest";

let search = "";
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Адрес страницы в тестах: `push` и `replace` меняют его, и компонент перерисовывается. */
export const nav = {
  get search() {
    return search;
  },
  set(value: string) {
    search = value;
    listeners.forEach((listener) => listener());
  },
  push: vi.fn((href: string) => nav.set(href.split("?")[1] ?? "")),
  replace: vi.fn((href: string) => nav.set(href.split("?")[1] ?? "")),
  reset(value = "") {
    nav.push.mockClear();
    nav.replace.mockClear();
    nav.set(value);
  },
};

export function navigationModule(pathname: string) {
  return {
    useRouter: () => ({ push: nav.push, replace: nav.replace, back: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(useSyncExternalStore(subscribe, () => search)),
    usePathname: () => pathname,
  };
}

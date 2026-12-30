"use client";

import { useEffect, useEffectEvent, useState } from "react";

const DELAY = 300;

/**
 * Поле поиска, которое живёт в адресе (`?q=`). Набранное уходит в адрес с задержкой, а когда
 * адрес сменился не отсюда («Назад», меню, ссылка), поле показывает то, по чему отобран список.
 */
export function useSearchInput(value: string, commit: (next: string) => void) {
  const [state, setState] = useState<{ text: string; value: string; sent: string | null }>({
    text: value,
    value,
    sent: null,
  });
  if (state.value !== value) {
    const own = value === state.sent;
    setState({ text: own ? state.text : value, value, sent: own ? value : null });
  }
  const { text } = state;

  const send = useEffectEvent(() => {
    const next = text.trim();
    if (next === value) return;
    setState((current) => ({ ...current, sent: next }));
    commit(next);
  });
  useEffect(() => {
    const timer = setTimeout(send, DELAY);
    return () => clearTimeout(timer);
  }, [text]);

  return [text, (next: string) => setState((current) => ({ ...current, text: next }))] as const;
}

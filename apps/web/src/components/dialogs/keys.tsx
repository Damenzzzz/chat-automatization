import type { ReactNode } from "react";

/** Нажатие на клавишу во время набора текста — это текст, а не команда. */
export function isTyping(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || !element.tagName) return false;
  return element.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(element.tagName);
}

/** Одна буква без модификаторов: так команда не мешает ⌘K, вводу и чтению с экрана. */
export function plainKey(event: KeyboardEvent): string | null {
  if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return null;
  if (isTyping(event.target)) return null;
  return event.key.length === 1 ? event.key.toLowerCase() : event.key;
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-5 justify-center rounded-sm bg-paper px-1 font-sans text-xs font-semibold text-ink shadow-[inset_0_-1px_0_var(--line)]">
      {children}
    </kbd>
  );
}

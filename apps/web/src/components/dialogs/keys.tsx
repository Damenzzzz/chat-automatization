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
  if (event.key.length !== 1) return event.key;
  // В русской и казахской раскладке буква другая, а клавиша та же.
  const latin = /^Key([A-Z])$/.exec(event.code)?.[1];
  return (/[^\x00-\x7f]/.test(event.key) && latin ? latin : event.key).toLowerCase();
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-5 justify-center rounded-sm bg-paper px-1 font-sans text-xs font-semibold text-ink shadow-[inset_0_-1px_0_var(--line)]">
      {children}
    </kbd>
  );
}

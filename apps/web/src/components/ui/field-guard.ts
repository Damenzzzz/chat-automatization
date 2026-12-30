import { useRef, type RefObject, type SyntheticEvent } from "react";

const LOSE = "Введённое не сохранено. Закрыть без сохранения?";
const FAILED = '[role="alert"], [aria-invalid="true"]';

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isField(target: unknown): target is Field {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

function read(field: Field): string {
  const toggle = field instanceof HTMLInputElement && /^(checkbox|radio)$/.test(field.type);
  return toggle ? String(field.checked) : field.value;
}

/**
 * Не даёт потерять введённое в окне: перед закрытием мимо кнопок формы спрашивает.
 * `watch` ставится на само окно, `mayClose()` зовётся перед закрытием.
 */
export function useFieldGuard(root: RefObject<HTMLElement | null>) {
  const before = useRef(new Map<Field, string>());
  const sent = useRef(new Map<Field, string>());

  function remember(event: SyntheticEvent) {
    const field = event.target;
    if (!isField(field) || !field.form || field.type === "search") return;
    if (!before.current.has(field)) before.current.set(field, read(field));
  }

  function dirty(): boolean {
    const node = root.current;
    if (!node) return false;
    if (node.querySelector("[data-form-footer][data-dirty]")) return true;
    const failed = node.querySelector(FAILED) !== null;
    return [...before.current].some(([field, value]) => {
      if (!node.contains(field) || field.form?.querySelector("[data-form-footer]")) return false;
      const now = read(field);
      return now !== value && (failed || sent.current.get(field) !== now);
    });
  }

  return {
    watch: {
      onFocusCapture: remember,
      onPointerDownCapture: remember,
      onKeyDownCapture: remember,
      onSubmitCapture: (event: SyntheticEvent) => {
        if (!(event.target instanceof HTMLFormElement)) return;
        for (const field of event.target.elements) {
          if (isField(field)) sent.current.set(field, read(field));
        }
      },
    },
    mayClose: () => !dirty() || window.confirm(LOSE),
  };
}

/** Точка попала в само окно, а не в затемнение вокруг: отступы окна — тоже окно. */
export function insideBox(
  node: Element,
  { clientX, clientY }: { clientX: number; clientY: number },
) {
  const box = node.getBoundingClientRect();
  return clientX > box.left && clientX < box.right && clientY > box.top && clientY < box.bottom;
}

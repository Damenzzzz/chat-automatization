import type { ReactNode } from "react";

import { Button } from "./button";

/** Ссылка ведёт на запись, которой нет: удалена, из другого магазина или с ошибкой в адресе. */
export function MissingRecord({
  title,
  children,
  onClose,
  closeLabel = "Закрыть",
}: {
  title: string;
  children?: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
}) {
  return (
    <div role="alert" className="rounded-[20px] bg-sun-soft px-5 py-4 text-sm text-ink">
      <p className="font-semibold">{title}</p>
      <p className="mt-1">
        {children ?? "Её могли удалить, или ссылка ведёт в другой магазин. Проверьте адрес."}
      </p>
      {onClose && (
        <Button variant="secondary" className="mt-3" onClick={onClose}>
          {closeLabel}
        </Button>
      )}
    </div>
  );
}

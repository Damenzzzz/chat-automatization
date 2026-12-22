import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import GlobalError from "./global-error";

describe("GlobalError", () => {
  it("рисует свою страницу без стилей приложения", () => {
    const html = renderToStaticMarkup(<GlobalError error={new Error("x")} retry={vi.fn()} />);

    expect(html).toContain('<html lang="ru">');
    expect(html).toContain("Satushy не открылся");
    expect(html).toContain("Попробовать снова");
    expect(html).not.toContain("class=");
  });

  it("кнопка повторяет загрузку", () => {
    const retry = vi.fn();
    const tree = GlobalError({ error: new Error("x"), retry });
    const find = (node: unknown): { props: { onClick?: () => void } } | null => {
      if (!node || typeof node !== "object" || !("props" in node)) return null;
      const element = node as {
        type: unknown;
        props: { onClick?: () => void; children?: unknown };
      };
      if (element.type === "button") return element;
      const children = ([] as unknown[]).concat(element.props.children ?? []);
      for (const child of children) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };

    find(tree)?.props.onClick?.();

    expect(retry).toHaveBeenCalledOnce();
  });
});

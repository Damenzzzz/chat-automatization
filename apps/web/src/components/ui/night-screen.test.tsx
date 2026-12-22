import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import ErrorPage from "@/app/error";
import NotFound from "@/app/not-found";

describe("экраны ошибок", () => {
  it("ошибка говорит, что делать, и повторяет загрузку", async () => {
    const reset = vi.fn();
    render(<ErrorPage reset={reset} />);
    expect(screen.getByRole("heading", { name: "Страница не открылась" })).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(reset).toHaveBeenCalledOnce();
  });

  it("на несуществующей странице ведёт в кабинет", () => {
    render(<NotFound />);
    expect(screen.getByRole("heading", { name: "Такой страницы нет" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Открыть кабинет" })).toHaveAttribute(
      "href",
      "/overview",
    );
  });
});

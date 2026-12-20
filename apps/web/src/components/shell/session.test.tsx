import { act } from "@testing-library/react";
import { Suspense, use, type ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { SWRConfig } from "swr";
import { afterEach, expect, test, vi } from "vitest";

import { SessionProvider, useSession } from "./session";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));

const owner = { id: "u1", role: "owner", tenant_id: "t1", demo: false };

function Role() {
  const { isOwner, me } = useSession();
  return <p>{isOwner && me ? "владелец" : "гость"}</p>;
}

function Late({ gate }: { gate: Promise<void> | null }) {
  if (gate) use(gate);
  return <Role />;
}

function tree(children: ReactNode) {
  return (
    <SWRConfig
      value={{
        fallback: { "/me": owner, "/shop": { name: "Пион" } },
        revalidateOnMount: false,
        provider: () => new Map(),
      }}
    >
      <SessionProvider>
        <Suspense fallback={<p>загрузка</p>}>{children}</Suspense>
      </SessionProvider>
    </SWRConfig>
  );
}

afterEach(() => {
  document.body.innerHTML = "";
});

test("на сервере роль не отдаётся", () => {
  expect(renderToString(tree(<Late gate={null} />))).toContain("гость");
});

test("блок, который гидратируется позже оболочки, не расходится с сервером", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  container.innerHTML = renderToString(tree(<Late gate={null} />));

  let open = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const recoverable = vi.fn();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});

  await act(async () => {
    hydrateRoot(container, tree(<Late gate={gate} />), { onRecoverableError: recoverable });
  });
  expect(container.textContent).toBe("гость");

  await act(async () => {
    open();
    await gate;
  });

  expect(recoverable).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
  expect(container.textContent).toBe("владелец");
  errors.mockRestore();
});

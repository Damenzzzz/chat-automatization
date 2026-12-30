import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { visibleNavGroups } from "@/components/shell/nav";

import { config, proxy } from "./proxy";

describe("proxy", () => {
  it("закрывает без входа каждый раздел меню", () => {
    const hrefs = [true, false]
      .flatMap((isAdmin) => visibleNavGroups({ isOwner: true, isAdmin }))
      .flatMap((group) => group.items.map((item) => item.href));
    expect(config.matcher).toEqual(expect.arrayContaining(hrefs));
  });

  it("после входа возвращает на ту же запись", () => {
    const response = proxy(new NextRequest("http://localhost/leads?id=l1"));
    expect(response.headers.get("location")).toBe("http://localhost/login?next=%2Fleads%3Fid%3Dl1");
  });
});

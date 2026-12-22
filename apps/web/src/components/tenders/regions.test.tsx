import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it } from "vitest";

import { placeNames, regionName, RegionPicker } from "./regions";

it("называет регион по началу кода", () => {
  expect(regionName("75")).toBe("Алматы");
  expect(regionName("710000000")).toBe("Астана");
  expect(regionName("551010000")).toBe("Павлодарская (551010000)");
  expect(regionName("99")).toBe("КАТО 99");
  expect(placeNames(["750000000", "75"])).toBe("Алматы");
});

it("отмечает регионы и не теряет коды, которых нет в списке", async () => {
  function Host() {
    const [value, setValue] = useState(["5510"]);
    return (
      <>
        <RegionPicker value={value} onChange={setValue} />
        <output>{value.join(",")}</output>
      </>
    );
  }
  render(<Host />);
  expect(screen.getByLabelText("Павлодарская (5510)")).toBeChecked();
  await userEvent.click(screen.getByLabelText("Астана"));
  expect(screen.getByRole("status")).toHaveTextContent("5510,71");
  await userEvent.click(screen.getByLabelText("Павлодарская (5510)"));
  expect(screen.getByRole("status")).toHaveTextContent("71");
});

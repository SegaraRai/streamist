import { expect, it } from "vite-plus/test";

import { formatCreditRoles } from "./credit-role-names.ts";

it("names each role once, with its own label where it has one", () => {
  expect(
    formatCreditRoles(
      [
        { role: "composer" },
        { role: "arranger", roleLabel: "Strings arrangement" },
        { role: "composer" },
      ],
      (descriptor) => descriptor.message ?? "",
    ),
  ).toBe("Composer, Strings arrangement");
});

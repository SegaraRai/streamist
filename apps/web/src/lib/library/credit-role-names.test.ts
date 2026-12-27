import { expect, it } from "vite-plus/test";

import { formatCreditRoles } from "./credit-role-names.ts";

it("deduplicates credit roles and uses custom role labels when provided", () => {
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

import { expect, it } from "vite-plus/test";

import { entityKey } from "./entity-key.ts";

it("keeps the form that stored libraries use", () => {
  expect(entityKey("track", "0198ad68-0e00-7000-8000-000000000001")).toBe(
    "track:0198ad68-0e00-7000-8000-000000000001",
  );
  expect(entityKey("audioVariant", "a1")).toBe("audioVariant:a1");
});

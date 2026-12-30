import { defineConfig } from "vite-plus";

import { testLimits } from "../../vite.test-limits.ts";

export default defineConfig({
  test: testLimits,
  run: {
    tasks: {
      check: {
        command: "tsrs --noEmit",
        cache: true,
      },
      lint: {
        command: "vp lint",
        cache: true,
      },
      test: {
        command: "vp test run --passWithNoTests",
        cache: true,
      },
    },
  },
});

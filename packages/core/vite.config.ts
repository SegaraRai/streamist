import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";
import { testLimits } from "../../vite.test-limits.ts";

export default defineConfig({
  test: testLimits,
  run: {
    tasks: {
      check: {
        command: "vp check",
        cache: {
          input: [{ auto: true }, "!node_modules/**", ...buildOutputExcludes],
        },
      },
      lint: {
        command: "vp lint",
        cache: {
          input: [{ auto: true }, "!node_modules/**", ...buildOutputExcludes],
        },
      },
      test: {
        command: "vp test",
        cache: {
          input: [{ auto: true }, ...buildOutputExcludes],
        },
      },
    },
  },
});

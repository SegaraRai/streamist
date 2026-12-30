import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";
import { testLimits } from "../../vite.test-limits.ts";

const cacheInput = [{ auto: true }, "!node_modules/**", ...buildOutputExcludes];

export default defineConfig({
  run: {
    tasks: {
      check: {
        command: "vp check",
        cache: { input: cacheInput },
      },
      lint: {
        command: "vp lint",
        cache: { input: cacheInput },
      },
      test: {
        command: "vp test",
        cache: { input: cacheInput },
      },
    },
  },
  test: {
    ...testLimits,
    include: ["src/**/*.test.ts"],
  },
});

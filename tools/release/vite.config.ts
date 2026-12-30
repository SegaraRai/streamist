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
      // Pass write or check.
      licenses: {
        command: "node src/bin/licenses.ts",
        cache: false,
      },
      // Pass sync, check or print.
      version: {
        command: "node src/bin/version.ts",
        cache: false,
      },
      "version:check": {
        command: "node src/bin/version.ts check",
        cache: false,
      },
    },
  },
  test: {
    ...testLimits,
    include: ["src/**/*.test.ts"],
  },
});

import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../vite.cache-inputs.ts";
import { testLimits } from "../vite.test-limits.ts";

const cacheInput = [{ auto: true }, "!node_modules/**", ...buildOutputExcludes];

export default defineConfig({
  test: {
    ...testLimits,
    include: ["src/**/*.test.ts"],
  },
  run: {
    tasks: {
      check: {
        command: "tsrs --noEmit",
        cache: {
          input: cacheInput,
        },
      },
      test: {
        command: "vp test run",
        cache: {
          input: cacheInput,
        },
      },
      setup: {
        command: "node src/bin/setup.ts",
        cache: false,
      },
      deploy: {
        command: "node src/bin/deploy.ts",
        cache: false,
      },
      "setup-link": {
        command: "node src/bin/deploy.ts setup-link",
        cache: false,
      },
    },
  },
});

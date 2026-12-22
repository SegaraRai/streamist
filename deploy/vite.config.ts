import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../vite.cache-inputs.ts";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
  run: {
    tasks: {
      check: {
        command: "vp exec tsrs --noEmit",
        cache: false,
      },
      test: {
        command: "vp test run",
        cache: {
          input: [{ auto: true }, "!node_modules/**", ...buildOutputExcludes],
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

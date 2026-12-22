import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";

export default defineConfig({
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

import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";

const cacheInput = [{ auto: true }, "!node_modules/**", ...buildOutputExcludes];

export default defineConfig({
  run: {
    tasks: {
      check: {
        command: "vp check",
        cache: {
          input: cacheInput,
        },
      },
      lint: {
        command: "vp lint",
        cache: {
          input: cacheInput,
        },
      },
      "kanji-readings": {
        command: "node src/bin/kanji-readings.ts",
        cache: false,
      },
    },
  },
});

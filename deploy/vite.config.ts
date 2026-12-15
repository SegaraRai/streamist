import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      check: {
        command: "vp exec tsc --noEmit",
        cache: false,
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

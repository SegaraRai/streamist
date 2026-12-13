import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      check: {
        command: "vp exec tsc --noEmit",
        cache: false,
      },
      setup: {
        command: "node setup.ts",
        cache: false,
      },
      deploy: {
        command: "node deploy.ts",
        cache: false,
      },
      "setup-link": {
        command: "node deploy.ts setup-link",
        cache: false,
      },
    },
  },
});

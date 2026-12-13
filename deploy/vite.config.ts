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
    },
  },
});

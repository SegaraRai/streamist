import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      check: {
        command: "tsc --noEmit",
        cache: true,
      },
      lint: {
        command: "vp lint",
        cache: true,
      },
      test: {
        command: "vp test run --passWithNoTests",
        cache: true,
      },
    },
  },
});

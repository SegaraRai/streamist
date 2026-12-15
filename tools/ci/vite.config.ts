import { defineConfig } from "vite-plus";

const cacheInput = [{ auto: true }, "!node_modules/**"];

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
    include: ["src/**/*.test.ts"],
  },
});

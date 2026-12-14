import { defineConfig } from "vite-plus";

export default defineConfig({
  run: {
    tasks: {
      check: {
        command: "vp check",
        cache: {
          input: [{ auto: true }, "!node_modules/**"],
        },
      },
      lint: {
        command: "vp lint",
        cache: {
          input: [{ auto: true }, "!node_modules/**"],
        },
      },
      test: {
        command: "vp test",
        cache: {
          input: [{ auto: true }],
        },
      },
    },
  },
});

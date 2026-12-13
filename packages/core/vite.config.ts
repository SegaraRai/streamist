import { defineConfig } from "vite-plus";

export default defineConfig({
  pack: {
    clean: true,
    dts: { eager: true },
    entry: { index: "src/index.ts" },
  },
  run: {
    tasks: {
      build: {
        command: "vp pack",
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
      check: {
        command: "vp check",
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
      lint: {
        command: "vp lint",
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
      test: {
        command: "vp test",
        cache: {
          input: [{ auto: true }, "!dist/**"],
        },
      },
    },
  },
});

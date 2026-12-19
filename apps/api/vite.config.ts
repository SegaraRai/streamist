import { defineConfig } from "vite-plus";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
  },
  run: {
    tasks: {
      dev: {
        command: "vp exec cf dev",
        cache: false,
      },
      build: {
        command:
          "vp exec wrangler deploy src/index.ts --name streamist-api-dry-run --dry-run --outdir dist --compatibility-date 2026-12-17 --compatibility-flags nodejs_compat",
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
          output: ["dist/**"],
        },
      },
      check: {
        command: "vp exec tsrs --noEmit",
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
        command: "vp test run",
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
    },
  },
});

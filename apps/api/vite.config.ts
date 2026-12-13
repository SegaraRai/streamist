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
          "vp exec wrangler deploy src/index.ts --name streamist-api-dry-run --dry-run --outdir dist --compatibility-date 2026-07-30 --compatibility-flags nodejs_compat",
        dependsOn: ["@streamist/core#build"],
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
          output: ["dist/**"],
        },
      },
      check: {
        command: "vp exec tsc --noEmit",
        dependsOn: ["@streamist/core#build"],
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
      lint: {
        command: "vp lint",
        dependsOn: ["@streamist/core#build"],
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
      test: {
        command: "vp test run",
        dependsOn: ["@streamist/core#build"],
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
        },
      },
    },
  },
});

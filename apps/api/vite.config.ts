import { cloudflare } from "@cloudflare/vite-plugin";
import reylo from "reylo/vite";
import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";

const isVitest = Boolean(process.env.VITEST);

export default defineConfig({
  plugins: [reylo(), ...(isVitest ? [] : [cloudflare()])],
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
  },
  run: {
    tasks: {
      "db:prepare": {
        command: "node scripts/prepare-db.ts",
        cache: {
          input: [
            "scripts/prepare-db.ts",
            "src/sandbox-db/schema.ts",
            "migrations/**/*.sql",
            "src/playback/schema.ts",
            "src/library/schema.ts",
            "src/library/migrate.ts",
            "src/library/relational-schema.ts",
            "src/sync/ordered-relations.ts",
          ],
          output: [".reylo-dev/**"],
        },
      },
      dev: {
        command: "vp exec cf dev",
        dependsOn: ["db:prepare"],
        cache: false,
      },
      build: {
        // Supply a placeholder image reference so dry-run builds bundle the Worker without invoking Docker.
        command: "STREAMIST_TRANSCODER_IMAGE=dry-run vp build",
        dependsOn: ["db:prepare"],
        cache: {
          input: [
            { auto: true },
            "!node_modules/**",
            "!dist/**",
            "!.cloudflare/**",
            "!.reylo-dev/**",
            ...buildOutputExcludes,
          ],
          output: [".cloudflare/**"],
        },
      },
      check: {
        command: "tsrs --noEmit --runExternalCode",
        dependsOn: ["db:prepare"],
        cache: {
          input: [
            { auto: true },
            "!node_modules/**",
            "!dist/**",
            "!.cloudflare/**",
            "!.reylo-dev/**",
            ...buildOutputExcludes,
          ],
        },
      },
      lint: {
        command: "TSRS_LINT_RUN_EXTERNAL_CODE=1 vp lint",
        dependsOn: ["db:prepare"],
        cache: {
          input: [
            { auto: true },
            "!node_modules/**",
            "!dist/**",
            "!.cloudflare/**",
            "!.reylo-dev/**",
            ...buildOutputExcludes,
          ],
        },
      },
      test: {
        command: "vp test run",
        dependsOn: ["db:prepare"],
        cache: {
          input: [
            { auto: true },
            "!node_modules/**",
            "!dist/**",
            "!.cloudflare/**",
            "!.reylo-dev/**",
            ...buildOutputExcludes,
          ],
        },
      },
    },
  },
});

import { isAbsolute, resolve } from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";
import reylo from "reylo/vite";
import { defineConfig, normalizePath, type Plugin } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";
import { testLimits } from "../../vite.test-limits.ts";

const isVitest = Boolean(process.env.VITEST);

// `cf d1 migrations apply --local` finds a database only by a UUID, and the configuration names none.
const LOCAL_ACCOUNTS_ID = "00000000-0000-4000-8000-000000000001";

/**
 * The Cloudflare Vite plugin adds every module imported by `cloudflare.config.ts` to `server.fs.deny`,
 * even when the Worker imports those modules too. Allow them and keep only `cloudflare.config.ts` denied.
 */
function allowConfigImports(): Plugin {
  const config = normalizePath(resolve(import.meta.dirname, "cloudflare.config.ts"));
  return {
    name: "streamist:allow-config-imports",
    config: {
      order: "post",
      handler({ server }) {
        if (server?.fs?.deny) {
          server.fs.deny = server.fs.deny.filter((path) => !isAbsolute(path) || path === config);
        }
      },
    },
  };
}

function worker(command: "build" | "serve") {
  return [
    cloudflare({
      // workerd cannot run Containers on Windows, and the server would refuse to start.
      containers: process.platform !== "win32",
      config: (loaded) => {
        if (command === "build") {
          return loaded;
        }
        return {
          ...loaded,
          worker: {
            ...loaded.worker,
            env: {
              ...loaded.worker.env,
              ACCOUNTS: {
                type: "d1",
                id: LOCAL_ACCOUNTS_ID,
              },
            },
          },
        };
      },
    }),
    allowConfigImports(),
  ];
}

export default defineConfig(({ command }) => ({
  plugins: [reylo(), ...(isVitest ? [] : worker(command))],
  // The web app looks for the API here.
  server: {
    port: 8716,
    strictPort: true,
  },
  test: {
    ...testLimits,
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
  },
  run: {
    tasks: {
      "db:prepare": {
        command: "node scripts/prepare-db.ts",
        cache: {
          input: [
            "migrations/**/*.sql",
            "scripts/prepare-db.ts",
            "src/playback/schema.ts",
            "src/library/changes-schema.ts",
            "src/library/jobs-schema.ts",
            "src/library/migrate.ts",
            "src/library/relational-schema.ts",
            "src/library/schema.ts",
            "src/library/seen-schema.ts",
            "src/sandbox-db/schema.ts",
          ],
          output: [".reylo-dev/**"],
        },
      },
      "db:migrate-local": {
        command: `cf d1 migrations apply ${LOCAL_ACCOUNTS_ID} --local`,
        cache: false,
      },
      scale: {
        command: "node scripts/measure-scale.ts",
        cache: false,
      },
      dev: {
        command: "cf dev",
        dependsOn: ["db:prepare", "db:migrate-local"],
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
}));

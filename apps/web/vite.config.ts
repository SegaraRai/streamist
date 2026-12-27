import { stillwind } from "@stillwind/integration/vite";
import { LOCALES } from "@streamist/core/locale";
import adapterCloudflare from "@sveltejs/adapter-cloudflare";
import { sveltekit } from "@sveltejs/kit/vite";
import fetchletAdapter from "fetchlet/sveltekit";
import linguiForSvelte from "lingui-for-svelte/unplugin/vite";
import linguiMacro from "unplugin-lingui-macro/vite";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";
import { checkBundledPackages } from "./config/bundled-packages.ts";
import { streamistCspDirectives } from "./config/csp.ts";
import { streamistThemePrelude } from "./config/theme-prelude.ts";
import packageJson from "./package.json" with { type: "json" };

// One SvelteKit application serves both clients. `vp build` produces the Cloudflare Worker;
// `vp build --mode native` produces the fetchlet artifact that the Tauri host runs in-process.
// Platform differences are package imports (`#platform/*`) selected by the `native` condition.
const cacheExcludes = [
  "!node_modules/**",
  "!.svelte-kit/**",
  "!.svelte-kit-native/**",
  "!.cloudflare/**",
  "!dist/**",
  ...buildOutputExcludes,
];

export default defineConfig(({ command, mode }) => {
  const target = mode === "native" ? "native" : "web";
  // Fixtures are only for local UI development (`vp dev`), never tests or builds.
  const fixturesEnabled =
    command === "serve" &&
    mode !== "test" &&
    !process.env.VITEST &&
    target === "web" &&
    process.env.STREAMIST_USE_FIXTURES === "true";
  const conditions = [
    ...(target === "native" ? ["native"] : []),
    ...(fixturesEnabled ? ["streamist-fixtures"] : []),
  ];
  const testsBuild = process.env.STREAMIST_TEST_BUILT === "true";
  // The CI release ID keeps every config load belonging to one release on the same version.
  const releaseId = process.env.STREAMIST_WEB_RELEASE_ID?.trim() || "local";
  // Transforms and fixture routes introduce these imports after Vite's initial scan.
  // Discovering them mid-render restarts the optimizer during the first request.
  const developmentImports =
    command === "serve" && mode !== "test" && !process.env.VITEST
      ? [
          "lingui-for-svelte/runtime",
          "stillwind/runtime/development",
          ...(fixturesEnabled ? ["hono", "hono/cookie", "hono/utils/http-status"] : []),
        ]
      : [];

  return {
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(packageJson.version),
    },
    resolve: {
      conditions: [...conditions, ...defaultClientConditions],
    },
    // The API links to the web app at 8717. Fixtures need no API, so they leave that port free.
    server: {
      port: fixturesEnabled ? 8718 : 8717,
      strictPort: !fixturesEnabled,
    },
    optimizeDeps: {
      include: developmentImports,
    },
    ssr: {
      optimizeDeps: {
        include: developmentImports,
      },
      resolve: {
        conditions: [...conditions, ...defaultServerConditions],
      },
    },
    plugins: [
      checkBundledPackages(),
      // Compiles style() calls before Svelte compiles the templates.
      stillwind(),
      streamistThemePrelude(),
      linguiMacro(),
      linguiForSvelte(),
      sveltekit({
        compilerOptions: {
          experimental: {
            async: true,
          },
        },
        experimental: {
          remoteFunctions: true,
        },
        adapter:
          target === "native"
            ? fetchletAdapter({
                out: "dist/native",
                backend: "quickjs",
                rendering: "async",
                assets: true,
                // QuickJS has no Intl of its own.
                requirements: [
                  "Intl.DateTimeFormat",
                  "Intl.NumberFormat",
                  "Intl.PluralRules",
                  "Intl.Segmenter",
                ],
                intl: {
                  locales: [...LOCALES],
                  timeZoneData: "golden",
                },
              })
            : adapterCloudflare(),
        // Native builds use a separate outDir so they do not overwrite the Worker build.
        outDir: target === "native" ? ".svelte-kit-native" : ".svelte-kit",
        // kit.files is deprecated in favor of separate packages, but one app serves both targets:
        // native builds exclude the web service worker.
        // oxlint-disable typescript/no-deprecated
        ...(target === "native"
          ? {
              files: {
                serviceWorker: "src/service-worker.web-only",
              },
            }
          : {}),
        // oxlint-enable typescript/no-deprecated
        csp: {
          mode: "hash",
          directives: streamistCspDirectives(target),
        },
        version: {
          name: releaseId,
        },
        // The app shell registers the service worker manually; SvelteKit's auto-registration would
        // reinstall the worker on every page load.
        serviceWorker: {
          register: false,
        },
      }),
    ],
    test: {
      // Built-server SSR tests require a completed build and run via `test:built`.
      include: [testsBuild ? "tests/built/**/*.test.ts" : "**/*.test.ts"],
      exclude: ["**/node_modules/**", ...(testsBuild ? [] : ["tests/built/**"])],
    },
    run: {
      tasks: {
        dev: {
          command: "vp dev",
          cache: false,
        },
        sync: {
          command: "svelte-kit sync",
          cache: false,
        },
        // A build runs SvelteKit's sync step, which overwrites the generated metadata that checks,
        // lints and tests read. Building must not require those, so the workspace's tasks that do
        // both (`test`, `verify:*`) finish them before they build.
        build: {
          command: "vp build",
          dependsOn: ["sync"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
            output: [".svelte-kit/**", ".cloudflare/output/**"],
          },
        },
        // Serialized after the Worker build: both write SvelteKit's generated tsconfig.
        "build:native-pages": {
          command: "vp build --mode native",
          dependsOn: ["build"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
            output: [".svelte-kit-native/**", "dist/native/**", "!dist/native/playback/**"],
          },
        },
        // Headless playback host bundled as a single module for the native app.
        "build:native-player": {
          command: "vp build --config config/playback-host.config.ts",
          dependsOn: ["sync"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
            output: ["dist/playback-host/**"],
          },
        },
        // Packages all native assets embedded by the host. Runs after `build:native-pages` (which
        // clears `dist/native`) so the playback host bundle is written alongside the pages. Kept as
        // a separate task because it consumes build outputs excluded from other tasks' inputs.
        "build:native": {
          command:
            "fetchlet build dist/playback-host/player.mjs --out dist/native/playback --backend quickjs --require crypto",
          dependsOn: ["build:native-pages", "build:native-player"],
          cache: {
            input: [{ auto: true }, "!node_modules/**", "!dist/native/**"],
            output: ["dist/native/playback/**"],
          },
        },
        "verify:product": {
          command: "streamist-verify-web-release .cloudflare/output/v1/workers/default",
          dependsOn: ["build"],
          cache: false,
        },
        check: {
          // Each client is checked with its own package-import condition; both read only what
          // SvelteKit's sync step generates, not a build.
          command:
            "svelte-check --tsconfig ./tsconfig.json && svelte-check --tsconfig ./tsconfig.native.json",
          dependsOn: ["i18n:check"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        "i18n:extract": {
          command:
            "vp exec lingui extract --clean && vp exec lingui extract --clean --config lingui.native.config.ts",
          cache: false,
        },
        "i18n:compile": {
          command:
            "vp exec lingui compile && vp exec lingui compile --config lingui.native.config.ts",
          dependsOn: ["i18n:extract"],
          cache: false,
        },
        // Fast and frequently the first check to fail. Rewrites catalogs during comparison, so
        // downstream tasks that read catalogs depend on it.
        "i18n:check": {
          command: "streamist-check-i18n",
          dependsOn: ["sync"],
          cache: {
            input: [
              "lingui.config.ts",
              "lingui.native.config.ts",
              // Supported locale list used to validate catalogs.
              {
                pattern: "packages/core/src/locale.ts",
                base: "workspace",
              },
              "src/**",
              ...cacheExcludes,
            ],
          },
        },
        "check:routes": {
          command: "streamist-check-routes",
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        lint: {
          command: "TSRS_LINT_RUN_EXTERNAL_CODE=1 vp lint && stillwind check --max-warnings 0",
          dependsOn: ["i18n:check"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        "lint:styles": {
          command: "stillwind check --max-warnings 0",
          // It resolves the `$types` that SvelteKit's sync step generates.
          dependsOn: ["sync"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        "format:styles": {
          command: "stillwind check --fix",
          cache: false,
        },
        test: {
          command: "vp test run --passWithNoTests",
          dependsOn: ["i18n:check"],
          // Worker tests touch local Cloudflare state shared with the dev server.
          cache: false,
        },
        "test:built": {
          command: "STREAMIST_TEST_BUILT=true vp test run",
          dependsOn: ["build"],
          cache: false,
        },
        preview: {
          command: "vp preview",
          dependsOn: ["build"],
          cache: false,
        },
      },
    },
  };
});

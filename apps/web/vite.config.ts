import { stillwind } from "@stillwind/integration/vite";
import adapterCloudflare from "@sveltejs/adapter-cloudflare";
import { sveltekit } from "@sveltejs/kit/vite";
import fetchletAdapter from "fetchlet/sveltekit";
import linguiForSvelte from "lingui-for-svelte/unplugin/vite";
import linguiMacro from "unplugin-lingui-macro/vite";
import { defaultClientConditions, defaultServerConditions, defineConfig } from "vite-plus";

import { streamistCspDirectives } from "./config/csp.ts";
import { streamistThemePrelude } from "./config/theme-prelude.ts";

// One SvelteKit application serves both clients. `vp build` produces the Cloudflare Worker;
// `vp build --mode native` produces the fetchlet artifact that the Tauri host runs in-process.
// Platform differences are package imports (`#platform/*`) selected by the `native` condition.
const cacheExcludes = [
  "!node_modules/**",
  "!.svelte-kit/**",
  "!.svelte-kit-native/**",
  "!.cloudflare/**",
  "!dist/**",
];

export default defineConfig(({ mode }) => {
  const target = mode === "native" ? "native" : "web";
  const fixturesEnabled =
    target === "web" && (process.env.VITE_USE_FIXTURES === "true" || process.env.VITEST === "true");
  const conditions = [
    ...(target === "native" ? ["native"] : []),
    ...(fixturesEnabled ? ["streamist-fixtures"] : []),
  ];
  // The CI release ID keeps every config load belonging to one release on the same version.
  const releaseId = process.env.STREAMIST_WEB_RELEASE_ID?.trim() || "local";

  return {
    define:
      target === "native"
        ? {
            // Native packages are distributable applications. Preview fixtures must never be
            // enabled in them, including debug packages built by CI.
            "import.meta.env.VITE_USE_FIXTURES": JSON.stringify("false"),
          }
        : {},
    resolve: {
      conditions: [...conditions, ...defaultClientConditions],
    },
    ssr: {
      resolve: {
        conditions: [...conditions, ...defaultServerConditions],
      },
    },
    plugins: [
      {
        // Stillwind loads its stylesheet in each environment's buildStart through that
        // environment's resolver, which waits for the initial dependency scan, and the scan waits
        // for buildStart: development SSR never answers. The server environments skip the initial
        // scan and still optimize dependencies when they are first imported.
        name: "streamist:skip-server-dependency-scan",
        enforce: "post",
        configEnvironment(name, options) {
          if (name !== "client") {
            options.optimizeDeps = { ...options.optimizeDeps, entries: [] };
          }
        },
      },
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
                  locales: ["en", "ja"],
                  timeZoneData: "golden",
                },
              })
            : adapterCloudflare(),
        // Native builds write beside the Worker build so the two never replace each other.
        outDir: target === "native" ? ".svelte-kit-native" : ".svelte-kit",
        // kit.files is deprecated in favor of separate packages, but one app serves both targets:
        // only the folders differ, so splitting it would duplicate the whole app.
        // oxlint-disable typescript/no-deprecated
        files: {
          assets:
            target === "native" ? "static-product" : fixturesEnabled ? "static" : "static-product",
          ...(target === "native" ? { serviceWorker: "src/service-worker.web-only" } : {}),
        },
        // oxlint-enable typescript/no-deprecated
        csp: {
          mode: "hash",
          directives: streamistCspDirectives(target),
        },
        version: {
          name: releaseId,
        },
        // The app shell registers the service worker. A second registration, as the module that
        // SvelteKit makes of it, would reinstall the worker on every page load.
        serviceWorker: {
          register: false,
        },
      }),
    ],
    fmt: {
      svelte: true,
    },
    lint: {
      options: {
        typeAware: true,
        typeCheck: true,
      },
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
        build: {
          command: "vp build",
          dependsOn: ["sync"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
            output: [".svelte-kit/**", ".cloudflare/output/**"],
          },
        },
        // Serialized after the Worker build: both write SvelteKit's generated tsconfig.
        "build:native": {
          command: "vp build --mode native",
          dependsOn: ["build"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
            output: [".svelte-kit-native/**", "dist/native/**"],
          },
        },
        "verify:product": {
          command: "streamist-verify-web-release .cloudflare/output/v1/workers/default",
          dependsOn: ["build"],
          cache: false,
        },
        check: {
          // Builds perform SvelteKit's sync step; running sync beside a build can overwrite its
          // generated metadata while a bundle is still being emitted. Each client is checked
          // with its own package-import condition.
          command:
            "svelte-kit sync && svelte-check --tsconfig ./tsconfig.json && svelte-check --tsconfig ./tsconfig.native.json",
          dependsOn: ["build:native"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        "i18n:extract": {
          command: "vp exec lingui extract --clean",
          cache: false,
        },
        "i18n:compile": {
          command: "vp exec lingui compile",
          dependsOn: ["i18n:extract"],
          cache: false,
        },
        "i18n:check": {
          command: "streamist-check-i18n",
          dependsOn: ["check"],
          cache: {
            input: ["lingui.config.ts", "src/**", ...cacheExcludes],
          },
        },
        "check:routes": {
          command: "streamist-check-routes",
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        lint: {
          command: "vp lint && stillwind check --max-warnings 0",
          dependsOn: ["i18n:check"],
          cache: {
            input: [{ auto: true }, ...cacheExcludes],
          },
        },
        "format:styles": {
          command: "stillwind fmt",
          cache: false,
        },
        test: {
          command: "vp test run --passWithNoTests",
          dependsOn: ["lint"],
          // Worker tests touch local Cloudflare state shared with the dev server.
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

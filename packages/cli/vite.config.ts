import { defineConfig } from "vite-plus";

import { buildOutputExcludes } from "../../vite.cache-inputs.ts";
import { testLimits } from "../../vite.test-limits.ts";

const task = (command: string, output: string[] = []) => ({
  command,
  cache: {
    output,
    input: [
      { auto: true as const },
      "!node_modules/**",
      "!dist/**",
      "!dist-standalone/**",
      ...buildOutputExcludes,
    ],
  },
});

export default defineConfig({
  test: testLimits,
  pack: [
    {
      entry: {
        streamist: "src/bin/streamist.ts",
      },
      clean: true,
    },
    // The standalone executable cannot load npm packages, so it bundles every dependency except
    // the native keyring, which scripts/build-standalone.ts places next to the executable. Because
    // it embeds a single bundle file, dynamic imports must be inlined rather than emitted as
    // separate chunks.
    {
      entry: {
        streamist: "src/bin/streamist.ts",
      },
      outDir: "dist-standalone",
      clean: true,
      outputOptions: {
        codeSplitting: false,
      },
      deps: {
        alwaysBundle: [/.*/],
        neverBundle: ["@napi-rs/keyring"],
      },
    },
  ],
  run: {
    tasks: {
      build: task("vp pack", ["dist/**", "dist-standalone/**"]),
      // Pass --transcoder <path> --out <directory>; run on the platform it builds for.
      "build:standalone": {
        command: "node scripts/build-standalone.ts",
        dependsOn: ["build"],
        cache: false,
      },
      check: task("tsrs --noEmit"),
      test: task("vp test run"),
      lint: task("vp lint"),
    },
  },
});

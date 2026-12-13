import { defineConfig } from "vite-plus";

const task = (command: string, output: string[] = []) => ({
  command,
  dependsOn: ["@streamist/core#build"],
  cache: {
    output,
    input: [{ auto: true as const }, "!node_modules/**", "!dist/**", "!dist-standalone/**"],
  },
});
export default defineConfig({
  pack: [
    { entry: { streamist: "src/streamist.ts" }, clean: true },
    // The standalone executable cannot load npm packages, so it bundles every dependency except
    // the native keyring, which scripts/build-standalone.mjs places next to the executable.
    {
      entry: { streamist: "src/streamist.ts" },
      outDir: "dist-standalone",
      clean: true,
      deps: { alwaysBundle: [/.*/], neverBundle: ["@napi-rs/keyring"] },
    },
  ],
  run: {
    tasks: {
      build: task("vp pack", ["dist/**", "dist-standalone/**"]),
      check: task("vp exec tsc --noEmit"),
      test: task("vp test run"),
      lint: task("vp lint"),
    },
  },
});

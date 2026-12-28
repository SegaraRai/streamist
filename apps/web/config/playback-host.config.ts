import { fileURLToPath } from "node:url";

import { defineConfig } from "vite-plus";

import { checkBundledPackages } from "./bundled-packages.ts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * Single-module bundle for the headless playback host run by the native app without a WebView.
 * `fetchlet build` packages this artifact alongside the pages; see `build:windows`.
 */
export default defineConfig({
  root: at(".."),
  resolve: {
    conditions: ["native"],
  },
  ssr: {
    noExternal: true,
    resolve: {
      conditions: ["native", "worker"],
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [checkBundledPackages()],
  build: {
    ssr: at("../src/lib/playback/host/main.ts"),
    outDir: at("../dist/playback-host"),
    target: "es2023",
    minify: true,
    rolldownOptions: {
      external: ["fetchlet/runtime"],
      output: {
        entryFileNames: "player.mjs",
      },
    },
  },
});

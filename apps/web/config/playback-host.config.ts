import { fileURLToPath } from "node:url";

import { svelte } from "@sveltejs/vite-plugin-svelte";
import linguiMacro from "unplugin-lingui-macro/vite";
import { defineConfig } from "vite-plus";

import { checkBundledPackages } from "./bundled-packages.ts";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The player that the app's host runs without a page, as one module. `fetchlet build` makes the
 * artifact of it that the host embeds beside the pages; see `build:native`.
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
  plugins: [
    checkBundledPackages(),
    linguiMacro(),
    // The host runs no effects: state is compiled to plain values, as for the server.
    svelte({
      configFile: false,
    }),
  ],
  build: {
    ssr: at("../src/lib/playback/host/runtime/main.ts"),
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

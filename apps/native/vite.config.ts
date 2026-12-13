import { defineConfig } from "vite-plus";

// The native frontend is apps/web built with `--mode native` (dist/native), which the Tauri host
// in src-tauri embeds and renders in-process with fetchlet. This package owns the Tauri commands.
export default defineConfig({
  run: {
    tasks: {
      build: {
        command: "",
        dependsOn: ["@streamist/web#build:native"],
      },
      tauri: {
        command: "node scripts/native-profile.mjs debug",
        cache: false,
      },
      "tauri:dev": {
        command: "node scripts/native-profile.mjs debug dev",
        cache: false,
      },
      "tauri:build": {
        command: "node scripts/native-profile.mjs debug build",
        dependsOn: ["build"],
        cache: false,
      },
    },
  },
});

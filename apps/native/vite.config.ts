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
      // Runs a Tauri command with the debug or the production profile:
      // `vp run tauri android init`, `vp run tauri:production build --bundles nsis`.
      tauri: {
        command: "node scripts/native-profile.ts debug",
        cache: false,
      },
      "tauri:production": {
        command: "node scripts/native-profile.ts production",
        cache: false,
      },
      "tauri:dev": {
        command: "node scripts/native-profile.ts debug dev",
        cache: false,
      },
      "tauri:build": {
        command: "node scripts/native-profile.ts debug build",
        dependsOn: ["build"],
        cache: false,
      },
    },
  },
});

import { defineConfig } from "vite-plus";

export default defineConfig({
  build: {
    lib: {
      entry: ["src/index.ts", "src/playback.ts", "src/playback-presentation.ts"],
      formats: ["es"],
    },
  },
  run: {
    tasks: {
      build: {
        command: "vp build",
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
          output: ["dist/**"],
        },
      },
      check: {
        command: "tsc --noEmit",
        cache: true,
      },
      lint: {
        command: "vp lint",
        cache: true,
      },
      test: {
        command: "vp test run --passWithNoTests",
        cache: true,
      },
    },
  },
});

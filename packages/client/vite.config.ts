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
        dependsOn: ["@streamist/core#build"],
        cache: {
          input: [{ auto: true }, "!node_modules/**", "!dist/**"],
          output: ["dist/**"],
        },
      },
      check: {
        command: "tsc --noEmit",
        dependsOn: ["@streamist/core#build"],
        cache: true,
      },
      lint: {
        command: "vp lint",
        dependsOn: ["@streamist/core#build"],
        cache: true,
      },
      test: {
        command: "vp test run --passWithNoTests",
        dependsOn: ["@streamist/core#build"],
        cache: true,
      },
    },
  },
});

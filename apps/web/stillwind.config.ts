import { defineConfig, lintPresets } from "stillwind/config";

export default defineConfig({
  projects: [
    {
      css: "./src/stillwind.css",
      files: ["src/**/*.{ts,svelte}"],
      lint: {
        extends: [lintPresets.recommended, lintPresets.stylistic],
        rules: {
          // The interface is laid out for horizontal left-to-right text only.
          "prefer-logical-properties": "off",
          "conflicting-utilities": { severity: "warn", writingModes: ["horizontal-tb"] },
          "no-arbitrary-breakpoints": "deny",
          "no-arbitrary-colors": "deny",
          "no-arbitrary-spacing": "deny",
          "no-class-property": "deny",
          "no-important": "deny",
        },
      },
    },
  ],
});

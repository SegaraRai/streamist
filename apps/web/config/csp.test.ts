import { describe, expect, it } from "vite-plus/test";

import { streamistCspDirectives } from "./csp.ts";

describe.each(["web", "native"] as const)("CSP directives for %s pages", (target) => {
  const directives = streamistCspDirectives(target);

  // Fixture tests do not perform uploads, so this guards against accidentally blocking imports.
  it("allows imports to hash files with WebAssembly and upload to R2", () => {
    expect(directives["script-src"]).toContain("wasm-unsafe-eval");
    expect(directives["connect-src"]).toContain("https://*.r2.cloudflarestorage.com");
  });

  // Fixture tests do not store original images, so this guards against blocking the image viewer.
  it("allows the image viewer to load original images from R2", () => {
    expect(directives["img-src"]).toContain("https://*.r2.cloudflarestorage.com");
  });
});

import { describe, expect, it } from "vite-plus/test";

import { streamistCspDirectives } from "./csp.ts";

describe.each(["web", "native"] as const)("CSP directives for %s pages", (target) => {
  const directives = streamistCspDirectives(target);

  // Fixture tests do not perform uploads, so this guards against accidentally blocking imports.
  it("allows imports to hash files with WebAssembly and upload to R2", () => {
    expect(directives["script-src"]).toContain("wasm-unsafe-eval");
    expect(directives["connect-src"]).toContain("https://*.r2.cloudflarestorage.com");
  });

  it("does not allow images from signed R2 URLs, which browsers cannot cache", () => {
    expect(directives["img-src"]).not.toContain("https://*.r2.cloudflarestorage.com");
  });
});

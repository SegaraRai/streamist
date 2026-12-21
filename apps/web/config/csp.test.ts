import { describe, expect, it } from "vite-plus/test";

import { streamistCspDirectives } from "./csp.ts";

describe.each(["web", "native"] as const)("the policy of the %s pages", (target) => {
  const directives = streamistCspDirectives(target)!;

  // Fixtures upload nothing, so nothing else notices when imports are blocked.
  it("lets an import hash its files and upload them to the bucket", () => {
    expect(directives["script-src"]).toContain("wasm-unsafe-eval");
    expect(directives["connect-src"]).toContain("https://*.r2.cloudflarestorage.com");
  });

  // Fixtures store no originals, so nothing else notices when the viewer cannot show one.
  it("lets the image viewer show an original from the bucket", () => {
    expect(directives["img-src"]).toContain("https://*.r2.cloudflarestorage.com");
  });
});

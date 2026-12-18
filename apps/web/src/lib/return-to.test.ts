import { describe, expect, it } from "vite-plus/test";

import { safeReturnTo } from "./return-to.ts";

describe("safeReturnTo", () => {
  it("keeps relative paths with query strings and fragments", () => {
    expect(safeReturnTo("/")).toBe("/");
    expect(safeReturnTo("/albums/123")).toBe("/albums/123");
    expect(safeReturnTo("/oauth/authorize?client_id=streamist-cli&state=abc")).toBe(
      "/oauth/authorize?client_id=streamist-cli&state=abc",
    );
    expect(safeReturnTo("/settings#passkeys")).toBe("/settings#passkeys");
  });

  it("rejects protocol-relative, backslash, and external URLs", () => {
    for (const candidate of [
      null,
      undefined,
      "",
      "//evil.example/phish",
      "///evil.example/phish",
      "/\\evil.example/phish",
      "https://evil.example/",
      // oxlint-disable-next-line no-script-url
      "javascript:alert(1)",
      "evil.example/path",
    ]) {
      expect(safeReturnTo(candidate), String(candidate)).toBe("/");
    }
  });
});

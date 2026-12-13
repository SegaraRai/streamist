import { describe, expect, it } from "vite-plus/test";

import { applyApiSecurityHeaders, isTrustedWrite } from "./security.ts";

describe("API browser boundary", () => {
  it("allows reads and same-origin writes", () => {
    expect(isTrustedWrite(new Request("https://api.test/library"), ["https://app.test"])).toBe(
      true,
    );
    expect(
      isTrustedWrite(
        new Request("https://api.test/library", {
          method: "POST",
          headers: { origin: "https://app.test" },
        }),
        ["https://app.test"],
      ),
    ).toBe(true);
  });

  it("rejects cross-origin and origin-less writes", () => {
    expect(
      isTrustedWrite(
        new Request("https://api.test/library", {
          method: "DELETE",
          headers: { origin: "https://attacker.test" },
        }),
        ["https://app.test"],
      ),
    ).toBe(false);
    expect(
      isTrustedWrite(
        new Request("https://api.test/library", {
          method: "POST",
        }),
        ["https://app.test"],
      ),
    ).toBe(false);
  });

  it("allows the explicitly configured staging development origin", () => {
    expect(
      isTrustedWrite(
        new Request("https://api.test/library", {
          method: "POST",
          headers: { origin: "https://dev.music.example.com" },
        }),
        ["https://music.example.com", "https://dev.music.example.com"],
      ),
    ).toBe(true);
  });

  it("sets non-cacheable browser security headers", () => {
    const headers = new Headers();
    applyApiSecurityHeaders(headers);
    expect(headers.get("cache-control")).toBe("no-store");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("x-frame-options")).toBe("DENY");
  });
});

import { describe, expect, it } from "vite-plus/test";

import { safeReturnTo } from "./return-to.ts";

const ORIGIN = "https://music.example.com";
const HOME = `${ORIGIN}/`;

describe("safeReturnTo", () => {
  it("resolves paths with query strings and fragments to absolute URLs", () => {
    for (const path of [
      "/",
      "/albums/123",
      "/oauth/authorize?client_id=streamist-cli&state=abc",
      "/settings#passkeys",
    ]) {
      expect(safeReturnTo(path, ORIGIN)).toBe(`${ORIGIN}${path}`);
    }
    expect(safeReturnTo("/albums", "http://localhost:8717")).toBe("http://localhost:8717/albums");
  });

  it("returns the home page without a usable value", () => {
    for (const value of [null, undefined, "", "https://", "//"]) {
      expect(safeReturnTo(value, ORIGIN), String(value)).toBe(HOME);
    }
  });

  it("refuses URLs of other origins", () => {
    for (const value of [
      "//evil.example/phish",
      "///evil.example/phish",
      "/\\evil.example/phish",
      "/\t/evil.example/phish",
      "https://evil.example/",
      "https://music.example.com.evil.example/",
      "https://music.example.com@evil.example/",
      "http://music.example.com/",
      "https://music.example.com:8443/",
      "blob:https://music.example.com/id",
      // oxlint-disable-next-line no-script-url
      "javascript:alert(1)",
    ]) {
      expect(safeReturnTo(value, ORIGIN), value).toBe(HOME);
    }
  });

  it("stays on the origin when the path normalizes to one that starts with two slashes", () => {
    for (const value of [
      "/.//evil.example/phish",
      "/%2e//evil.example/phish",
      "/a/..//evil.example/phish",
      "/./\\evil.example/phish",
    ]) {
      const target = safeReturnTo(value, ORIGIN);
      expect(target, value).toBe(`${ORIGIN}//evil.example/phish`);
      // Where a browser on the login page goes with it.
      expect(new URL(target, `${ORIGIN}/login`).origin, value).toBe(ORIGIN);
    }
  });
});

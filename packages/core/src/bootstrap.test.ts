import { describe, expect, it } from "vite-plus/test";

import { decodeBase64UrlJson, encodeBase64UrlJson } from "./bootstrap.ts";

describe("bootstrap header encoding", () => {
  it("round-trips unicode session metadata without unsafe header characters", () => {
    const value = { displayName: "音楽ライブラリ 🎧", revision: 42 };
    const encoded = encodeBase64UrlJson(value);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(decodeBase64UrlJson(encoded)).toEqual(value);
  });

  it("rejects malformed values", () => {
    expect(() => decodeBase64UrlJson("invalid value")).toThrow(TypeError);
  });
});

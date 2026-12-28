import { describe, expect, it } from "vite-plus/test";

import { mediaPath, resolveNativeMediaUrl } from "./media-url.ts";

const PREFIX = `/a/${"a".repeat(64)}/p/owner`;

describe("native media URL resolution", () => {
  it("constructs one canonical custom-protocol image URL without encoded separators", () => {
    const resolved = resolveNativeMediaUrl(
      "https://music.example.com/media/image/cover_01-test",
      "image",
      PREFIX,
    );

    expect(resolved).toBe(`http://streamist-media.localhost${PREFIX}/media/image/cover_01-test`);
    expect(resolved).not.toMatch(/%2f|%252f/i);
  });

  it("maps the original file of an image", () => {
    expect(
      resolveNativeMediaUrl("https://music.example.com/media/source/scan-1", "image", PREFIX),
    ).toBe(`http://streamist-media.localhost${PREFIX}/media/source/scan-1`);
  });

  it("extracts the same canonical media path from both HTTPS and native-protocol URLs", () => {
    const source = "https://music.example.com/media/image/cover";
    expect(mediaPath(source)).toBe("/media/image/cover");
    expect(mediaPath(resolveNativeMediaUrl(source, "image", PREFIX))).toBe("/media/image/cover");
  });

  it.each([
    ["audio purpose", "https://example.test/media/image/cover", "audio"],
    ["non-HTTPS source", "http://example.test/media/image/cover", "image"],
    ["relative source", "/media/image/cover", "image"],
    ["query string", "https://example.test/media/image/cover?variant=1", "image"],
    ["fragment", "https://example.test/media/image/cover#variant", "image"],
    ["nested path", "https://example.test/media/image/cover/variant", "image"],
    ["encoded separator", "https://example.test/%2Fmedia%2Fimage%2Fcover", "image"],
    ["double-encoded separator", "https://example.test/%252Fmedia%252Fimage%252Fcover", "image"],
  ] as const)("does not promote $0", (_case, source, purpose) => {
    expect(resolveNativeMediaUrl(source, purpose, PREFIX)).toBe(source);
  });
});

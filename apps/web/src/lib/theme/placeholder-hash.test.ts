import { describe, expect, it } from "vite-plus/test";

import {
  decodeOklabDctRgb,
  decodePlaceholderBytes,
  placeholderBackdrop,
} from "./placeholder-hash.ts";

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function encodeBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64URL[(n >>> 18) & 63]! +
      BASE64URL[(n >>> 12) & 63]! +
      BASE64URL[(n >>> 6) & 63]! +
      BASE64URL[n & 63]!;
  }
  if (i < bytes.length) {
    const a = bytes[i]!;
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0;
    const n = (a << 16) | (b << 8);
    out +=
      BASE64URL[(n >>> 18) & 63]! +
      BASE64URL[(n >>> 12) & 63]! +
      (i + 1 < bytes.length ? BASE64URL[(n >>> 6) & 63]! : "");
  }
  return out;
}

describe("Oklab DCT placeholder decoder", () => {
  it("returns undefined for missing or unrecognized placeholder strings", () => {
    expect(placeholderBackdrop(null)).toBeUndefined();
    expect(placeholderBackdrop(undefined)).toBeUndefined();
    expect(placeholderBackdrop("")).toBeUndefined();
    expect(placeholderBackdrop("v2:" + "A".repeat(54))).toBeUndefined();
    expect(placeholderBackdrop("v1:too-short")).toBeUndefined();
  });

  it("round-trips 40 bytes through base64url", () => {
    const raw = Uint8Array.from({ length: 40 }, (_, i) => (i * 7 + 13) & 0xff);
    const encoded = `v1:${encodeBase64Url(raw)}`;
    expect(encoded).toHaveLength(57);
    expect(decodePlaceholderBytes(encoded)).toEqual(raw);
  });

  it("decodes a flat neutral DC payload to a valid PNG data URL", () => {
    const bytes = new Uint8Array(40);
    bytes[0] = 128; // mid lightness
    bytes[1] = 128; // neutral a (~0)
    bytes[2] = 128; // neutral b (~0)
    bytes[3] = 0; // zero AC scale
    bytes[4] = 0;
    bytes[5] = 0;
    bytes.fill(0x88, 6);

    const rgb = decodeOklabDctRgb(bytes);
    expect(rgb).toHaveLength(16 * 16 * 3);
    // Every pixel should be roughly the same neutral gray.
    expect(Math.abs(rgb[0]! - rgb[1]!)).toBeLessThanOrEqual(2);
    expect(Math.abs(rgb[1]! - rgb[2]!)).toBeLessThanOrEqual(2);
    expect(rgb[0]).toBe(rgb[rgb.length - 3]);

    const css = placeholderBackdrop(`v1:${encodeBase64Url(bytes)}`);
    expect(css).toMatch(/^url\("data:image\/png;base64,[A-Za-z0-9+/]+=*"\)$/u);

    // Verify the decoded PNG bytes begin with the PNG magic signature.
    const base64 = css!.slice('url("data:image/png;base64,'.length, -2);
    const pngBytes = Buffer.from(base64, "base64");
    expect([...pngBytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  });
});

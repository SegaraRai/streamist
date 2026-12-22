import { afterEach, describe, expect, it } from "vite-plus/test";

import { installMediaUrlResolver, resolveMediaUrl } from "./media.ts";

afterEach(() => installMediaUrlResolver((source) => source));

describe("media URL resolution", () => {
  it("leaves web media unchanged by default", () => {
    expect(resolveMediaUrl("https://streamist.app/media/image/cover", "image")).toBe(
      "https://streamist.app/media/image/cover",
    );
  });

  it("keeps the platform-specific policy behind one adapter", () => {
    installMediaUrlResolver((source, purpose) => `${purpose}:${source}`);
    expect(resolveMediaUrl("/media/image/cover", "image")).toBe("image:/media/image/cover");
  });
});

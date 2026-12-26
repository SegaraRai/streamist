import { UserIdSchema } from "@streamist/core/primitives";
import { describe, expect, it } from "vite-plus/test";

import { safeObjectKey, sha256, uuidV7 } from "./utils.ts";

describe("uuidV7", () => {
  it("creates a valid UUIDv7 accepted by the shared contract", () => {
    expect(UserIdSchema.safeParse(uuidV7()).success).toBe(true);
  });

  it("sorts by creation millisecond", () => {
    expect(uuidV7(2_000) > uuidV7(1_000)).toBe(true);
  });
});

describe("object ownership", () => {
  it("accepts only keys rooted in the owning user prefix", () => {
    expect(safeObjectKey("user-a", "users/user-a/tracks/track-a/file.weba")).toBe(true);
    expect(safeObjectKey("user-a", "users/user-b/tracks/track-a/file.weba")).toBe(false);
    expect(safeObjectKey("user-a", "users/user-a/../user-b/private")).toBe(false);
  });
});

describe("sha256", () => {
  it("returns URL-safe unpadded output", async () => {
    expect(await sha256("streamist")).toMatch(/^[\w-]{43}$/u);
  });
});

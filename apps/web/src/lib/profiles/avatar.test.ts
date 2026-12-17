import { expect, it } from "vite-plus/test";

import { profileAvatarId } from "./avatar.ts";

it("draws the owner profile as the account and a managed profile as itself", () => {
  expect(profileAvatarId({ id: "owner-profile", kind: "owner" }, "user")).toBe("user");
  expect(profileAvatarId({ id: "owner-profile", kind: "owner" }, null)).toBe("owner-profile");
  expect(profileAvatarId({ id: "kids", kind: "managed" }, "user")).toBe("kids");
});

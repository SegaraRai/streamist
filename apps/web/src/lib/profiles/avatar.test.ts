import { expect, it } from "vite-plus/test";

import { profileAvatarId } from "./avatar.ts";

it("uses the account user ID for owner profiles and the profile ID for managed profiles", () => {
  expect(profileAvatarId({ id: "owner-profile", kind: "owner" }, "user")).toBe("user");
  expect(profileAvatarId({ id: "owner-profile", kind: "owner" }, null)).toBe("owner-profile");
  expect(profileAvatarId({ id: "kids", kind: "managed" }, "user")).toBe("kids");
});

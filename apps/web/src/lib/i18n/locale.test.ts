import { expect, it } from "vite-plus/test";

import { isBeforeSignIn, isForAccount } from "./locale.ts";

it("distinguishes authenticated public routes from pre-sign-in routes", () => {
  expect(isForAccount("/(public)/(web)/oauth/consent")).toBe(true);
  expect(isForAccount("/(public)/(web)/oauth/code")).toBe(true);
  expect(isForAccount("/(public)/login")).toBe(false);
  expect(isForAccount(null)).toBe(false);
  expect(isBeforeSignIn("/(public)/login")).toBe(true);
  expect(isBeforeSignIn("/(public)/(web)/register")).toBe(true);
  expect(isBeforeSignIn("/(public)/(web)/offline")).toBe(false);
});

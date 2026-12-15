import { expect, it } from "vite-plus/test";

import { chosenScope, grantedScopes, normalizedScope } from "./scopes.ts";

it("reads from a stored scope only what the account holds and tokens carry", () => {
  const stored = "library:read members:read passkeys:write offline_access unknown";
  expect([...grantedScopes(stored, true)]).toEqual(["library:read", "members:read"]);
  expect([...grantedScopes(stored, false)]).toEqual(["library:read"]);
});

it("refuses a requested scope no token carries", () => {
  expect(normalizedScope("library:read passkeys:write")).toBeNull();
  expect(normalizedScope("offline_access")).toBeNull();
});

it("grants a chosen scope with what it implies", () => {
  expect(chosenScope("members:read members:write", ["members:write"])).toBe(
    "members:read members:write offline_access",
  );
  expect(chosenScope("library:read", ["members:write"])).toBeNull();
});

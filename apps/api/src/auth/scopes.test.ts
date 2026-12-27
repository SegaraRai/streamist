import { expect, it } from "vite-plus/test";

import { chosenScope, grantedScopes, normalizedScope } from "./scopes.ts";

it("filters stored scopes to those the account is eligible for and tokens can carry", () => {
  const stored = "library:read members:read passkeys:write offline_access unknown";
  expect([...grantedScopes(stored, true)]).toEqual(["library:read", "members:read"]);
  expect([...grantedScopes(stored, false)]).toEqual(["library:read"]);
});

it("rejects requested scopes that tokens cannot carry", () => {
  expect(normalizedScope("library:read passkeys:write")).toBeNull();
  expect(normalizedScope("offline_access")).toBeNull();
});

it("grants selected scopes along with their implied scopes", () => {
  expect(chosenScope("members:read members:write", ["members:write"])).toBe(
    "members:read members:write offline_access",
  );
  expect(chosenScope("library:read", ["members:write"])).toBeNull();
});

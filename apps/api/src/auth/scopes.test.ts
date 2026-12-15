import { OWNER_SCOPES, SCOPES } from "@streamist/core";
import { describe, expect, it } from "vite-plus/test";

import { grantedScopes, sessionScopes } from "./scopes.ts";

describe("owner scopes", () => {
  it("holds them only for the instance owner", () => {
    const stored = "library:read members:read offline_access unknown";
    expect([...grantedScopes(stored, true)]).toEqual(["library:read", "members:read"]);
    expect([...grantedScopes(stored, false)]).toEqual(["library:read"]);
  });

  it("gives a browser session every scope, but the owner's only to the owner", () => {
    expect([...sessionScopes(true)]).toEqual([...SCOPES]);
    const member = sessionScopes(false);
    expect(OWNER_SCOPES.some((scope) => member.has(scope))).toBe(false);
    expect(member.size).toBe(SCOPES.length - OWNER_SCOPES.length);
  });
});

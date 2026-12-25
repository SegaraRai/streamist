import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import { heldScopes, SCOPES, TOKEN_SCOPES, withImplied, type TokenScope } from "./scopes.ts";

describe("scope policies", () => {
  it("keeps passkeys, permissions and purging the trash or the history out of every token", () => {
    expect(TOKEN_SCOPES).not.toContain("grants:write");
    expect(TOKEN_SCOPES).not.toContain("passkeys:write");
    expect(TOKEN_SCOPES).not.toContain("library:purge");
    expect(TOKEN_SCOPES).not.toContain("history:purge");
    expect(TOKEN_SCOPES).toHaveLength(SCOPES.length - 4);
    expectTypeOf<"passkeys:write">().not.toExtend<TokenScope>();
    expectTypeOf<"grants:write">().not.toExtend<TokenScope>();
    expectTypeOf<"library:purge">().not.toExtend<TokenScope>();
    expectTypeOf<"history:purge">().not.toExtend<TokenScope>();
  });

  it("gives the owner's scopes to the owner only, and the rest to browsers only", () => {
    expect([...heldScopes({ owner: true, browser: true })]).toEqual(SCOPES);
    expect([...heldScopes({ owner: true, browser: false })]).toEqual(TOKEN_SCOPES);
    const member = heldScopes({ owner: false, browser: true });
    expect(member.has("passkeys:write")).toBe(true);
    expect(member.has("members:read")).toBe(false);
    expect(member.has("members:write")).toBe(false);
  });

  it("brings along what a scope implies, transitively and in order", () => {
    expect(withImplied(["members:write", "library:write"])).toEqual([
      "library:read",
      "library:write",
      "members:read",
      "members:write",
    ]);
    expect(withImplied(["passkeys:write"])).toEqual(["signins:read", "passkeys:write"]);
    expect(withImplied(["history:purge"])).toEqual(["history:read", "history:purge"]);
    expect(withImplied(["library:purge"])).toEqual([
      "library:read",
      "library:write",
      "library:purge",
    ]);
  });
});

import { describe, expect, it } from "vite-plus/test";

import { ClientContext } from "#lib/client-context.svelte.ts";

import { scopeFromPath, unscopedPath } from "../src/platform/native/scope.ts";
import { scopeFromPath as browserScope } from "../src/platform/web/scope.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);
const PROFILE = "0198f4ec-7bb9-7000-8000-000000000021";

describe("native page scopes", () => {
  it("reads the account and profile from the path and routes the rest", () => {
    expect(scopeFromPath(`/a/${A}/p/owner/albums/1`)).toEqual({
      account: A,
      profile: null,
      prefix: `/a/${A}/p/owner`,
    });
    expect(scopeFromPath(`/a/${A}/p/${PROFILE}`)?.profile).toBe(PROFILE);
    expect(unscopedPath(`/a/${A}/p/owner/albums/1`)).toBe("/albums/1");
    expect(unscopedPath(`/a/${A}/p/owner`)).toBe("/");
    expect(unscopedPath("/login")).toBeUndefined();
    for (const path of ["/albums", `/a/${A}/albums`, `/a/xyz/p/owner/`, `/a/${A}/p/../x`]) {
      expect(scopeFromPath(path)).toBeNull();
    }
  });

  it("isolates the same user and profile IDs of different accounts", () => {
    const keys = (client: ClientContext) => [
      client.key("streamist:last-session"),
      client.key("streamist:profiles"),
      client.profileKey("same-user"),
      client.href("/albums"),
    ];
    const a = new ClientContext(scopeFromPath(`/a/${A}/p/${PROFILE}/`)!);
    const b = new ClientContext(scopeFromPath(`/a/${B}/p/${PROFILE}/`)!);
    const owner = new ClientContext(scopeFromPath(`/a/${A}/p/owner/`)!);
    expect(keys(b).every((key) => !keys(a).includes(key))).toBe(true);
    expect(owner.profileKey("same-user")).not.toBe(a.profileKey("same-user"));
    // A native page's profile is its URL's; choosing another one is a navigation.
    a.chooseProfile(null);
    expect(a.profile).toBe(PROFILE);
  });

  it("keeps browser keys and paths as they were", () => {
    const client = new ClientContext(browserScope("/albums")!);
    expect(client.key("streamist:profiles")).toBe("streamist:profiles");
    expect(client.href("/albums")).toBe("/albums");
    expect(client.choosesProfile).toBe(true);
  });
});

import { expect, it } from "vite-plus/test";

import { EMPTY_SESSION } from "../playback/playback-hub.ts";
import { heldScopes } from "../scopes.ts";
import { searchReadings } from "../search/index.ts";
import { agentToolHandlers } from "./agent-tool-runner.ts";

it("runs a tool under the specified profile and includes the resolved profile in the result", async () => {
  const kids = {
    id: "019b2b6c-0000-7000-8000-000000000002",
    name: "Kids",
    kind: "managed",
    defaultVisibility: "hidden",
    policyRevision: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const owner = {
    ...kids,
    id: "019b2b6c-0000-7000-8000-000000000001",
    name: "Me",
    kind: "owner",
  };
  const seen: {
    path: string;
    profile: string | null;
  }[] = [];
  const tools = agentToolHandlers({
    async fetch(path, init) {
      seen.push({
        path,
        profile: new Headers(init.headers).get("x-streamist-profile"),
      });
      return path === "/manage/profiles"
        ? Response.json({
            ok: true,
            data: {
              profiles: [owner, kids],
              activeProfileId: owner.id,
            },
          })
        : Response.json({
            ok: true,
            data: {
              serverTime: 0,
              devices: [],
              session: EMPTY_SESSION,
            },
          });
    },
    userId: "01934c3a-0000-7000-8000-000000000001",
    newId: () => "01934c3a-0000-7000-8000-000000000003",
    searchReadings: () => searchReadings,
    scopes: heldScopes({
      owner: true,
      browser: false,
    }),
    previewSecret: "secret",
  });

  // Without a profile parameter, use the caller's default profile without fetching profiles or adding a profile field.
  const plain = await tools.get_playback({});
  expect(plain.value).not.toHaveProperty("profile");
  expect(seen).toEqual([{ path: "/playback", profile: null }]);

  seen.length = 0;
  const asKids = await tools.get_playback({
    profile: "kids",
  });
  expect(asKids).toMatchObject({
    isError: false,
    value: {
      profile: {
        id: kids.id,
        name: "Kids",
        kind: "managed",
      },
      devices: [],
    },
  });
  expect(seen).toEqual([
    { path: "/manage/profiles", profile: null },
    { path: "/playback", profile: kids.id },
  ]);

  const unknown = await tools.get_playback({
    profile: "Work",
  });
  expect(unknown).toMatchObject({
    isError: true,
    value: {
      outcome: "unknown_profile",
    },
  });
});

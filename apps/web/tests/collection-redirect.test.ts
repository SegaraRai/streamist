import { expect, it, vi } from "vite-plus/test";

import { resolveCollectionRedirect, type Bootstrap } from "../src/lib/server/bootstrap";

const OLD = "0198f4ec-7bb9-7000-8000-000000000001";
const MERGED = "0198f4ec-7bb9-7000-8000-000000000002";

const asked: string[] = [];

vi.mock("#platform/server", () => ({
  proxyApiRequest: async (_request: Request, url: URL) => {
    asked.push(url.pathname);
    return Response.json({ ok: true, data: { targetId: MERGED } });
  },
}));

/** Where a page leads whose library has `present`, and what it asked the API. */
async function redirectOf(routeId: string, path: string, id?: string, present: string[] = []) {
  asked.length = 0;
  const url = new URL(path, "https://music.example.com");
  const target = await resolveCollectionRedirect(
    {
      url,
      request: new Request(url),
      route: { id: routeId },
      params: id ? { id } : {},
    } as unknown as Parameters<typeof resolveCollectionRedirect>[0],
    {
      librarySnapshot: {
        entities: present.map((entityId) => ({ entityType: "album", id: entityId })),
      },
    } as unknown as Bootstrap,
  );
  return { target, asked: [...asked] };
}

it("leads from a merged album or artist to the one it is part of now", async () => {
  expect(await redirectOf("/(app)/albums/[id]/images", `/albums/${OLD}/images?x=1`, OLD)).toEqual({
    target: `/albums/${MERGED}/images?x=1`,
    asked: [`/api/library/redirects/album/${OLD}`],
  });
  expect((await redirectOf("/(app)/artists/[id]", `/artists/${OLD}`, OLD)).target).toBe(
    `/artists/${MERGED}`,
  );
});

it("asks nothing for what the library has, nor for other pages", async () => {
  const nothing = { target: null, asked: [] };
  expect(await redirectOf("/(app)/albums/[id]", `/albums/${OLD}`, OLD, [OLD])).toEqual(nothing);
  expect(await redirectOf("/(app)/playlists/[id]", `/playlists/${OLD}`, OLD)).toEqual(nothing);
  expect(await redirectOf("/(app)", "/")).toEqual(nothing);
});

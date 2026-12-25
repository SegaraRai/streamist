import { expect, it } from "vite-plus/test";

import { handlers } from "../test-fixtures.ts";

it("deletes an album through a library command against the revision the agent read", async () => {
  const { tools, requests } = handlers(() =>
    Response.json({
      ok: true,
      data: {
        revision: 7,
        commandId: "01934c3a-0000-7000-8000-000000000003",
        outcome: "applied",
        eventIds: [],
        errorCode: null,
      },
    }),
  );
  const albumId = "01934c3a-0000-7000-8000-000000000009";
  expect(await tools.delete_album({ albumId: albumId as never, baseRevision: 7 })).toMatchObject({
    isError: false,
  });
  expect(requests[1]).toMatchObject({
    path: "/manage/library/commands",
    body: {
      baseRevision: 7,
      command: {
        type: "album.delete",
        albumId,
      },
    },
  });
});

import { expect, it } from "vite-plus/test";

import { TrackIdSchema } from "../../primitives.ts";
import { handlers } from "../test-fixtures.ts";

it("executes a query and returns structured errors for query failures", async () => {
  const answer = {
    revision: 3,
    columns: ["track_id"],
    rows: [["01934c3a-0000-7000-8000-000000000010"]],
    idColumns: [{ column: "track_id", kind: "track" }],
    truncated: false,
  };
  const ran = handlers(() =>
    Response.json({
      ok: true,
      data: answer,
    }),
  );
  expect(await ran.tools.query_library({ sql: "SELECT id AS track_id FROM tracks" })).toEqual({
    value: {
      ...answer,
      note: expect.any(String),
    },
    isError: false,
  });
  expect(ran.requests).toEqual([
    {
      path: "/library/query",
      method: "POST",
      body: {
        sql: "SELECT id AS track_id FROM tracks",
      },
    },
  ]);

  // Return structured error codes so callers can distinguish query errors from server failures.
  for (const [status, code, message] of [
    [400, "invalid_query", "no such column: nope"],
    [422, "query_timeout", "The query took too long."],
    [503, "query_unavailable", "The query did not run."],
  ] as const) {
    const failed = handlers(() =>
      Response.json(
        {
          error: {
            message,
            status,
            code,
          },
        },
        {
          status,
        },
      ),
    );
    expect(await failed.tools.query_library({ sql: "SELECT nope FROM tracks" })).toEqual({
      value: {
        error: message,
        code,
      },
      isError: true,
    });
  }
});

it("lists the raw tags of a track's file only when asked to", async () => {
  const trackId = TrackIdSchema.parse("01934c3a-0000-7000-8000-000000000010");
  const details = { id: trackId, comment: null, lyrics: null, sourceTags: null, revision: 1 };
  const tags = [{ format: "vorbis", key: "ENCODER", value: "Lavf" }];
  const ran = handlers((path) =>
    Response.json({ ok: true, data: path.endsWith("/file-tags") ? { trackId, tags } : details }),
  );
  expect(await ran.tools.get_track_details({ trackId })).toEqual({
    value: details,
    isError: false,
  });
  expect(ran.requests).toHaveLength(1);
  expect(await ran.tools.get_track_details({ trackId, includeRawTags: true })).toEqual({
    value: { ...details, rawTags: tags },
    isError: false,
  });
});

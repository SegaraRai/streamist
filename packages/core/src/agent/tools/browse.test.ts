import { expect, it } from "vite-plus/test";

import { handlers } from "../test-fixtures.ts";

it("returns the SQL schema locally without calling the server", async () => {
  const { tools, requests } = handlers(() => Response.json({}));
  const { value } = await tools.get_library_schema({});
  expect(requests).toEqual([]);
  expect((value as { tables: { name: string }[] }).tables.map(({ name }) => name)).toContain(
    "tracks",
  );
  expect((value as { notes: string[] }).notes.join(" ")).toContain("LIKE");
});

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

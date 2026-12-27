import { expect, it } from "vite-plus/test";

import { handlers } from "../test-fixtures.ts";

it("imports music in three steps: stage, finish, commit", async () => {
  const sourceId = "01934c3a-0000-7000-8000-00000000000a";
  const sourceFileId = "01934c3a-0000-7000-8000-00000000000b";
  const answers = [
    {
      mode: "single",
      sourceId,
      sourceFileId,
      uploadUrl: "https://r2.example/u",
      expiresAt: "2026-01-01T00:00:00.000Z",
    },
    { outcome: "stored" },
    {
      job: {
        id: "01934c3a-0000-7000-8000-00000000000c",
        label: "a.flac",
        kind: "ingest",
        status: "queued",
        progress: {
          processed: 0,
          total: 1,
          percent: 0,
        },
        firstFilename: "a.flac",
        fileCount: 1,
        executor: "cloud",
        requestedAt: "2026-01-01T00:00:00.000Z",
        startedAt: null,
        finishedAt: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    },
  ];
  const { tools, requests } = handlers(() =>
    Response.json({
      ok: true,
      data: answers.shift(),
    }),
  );
  await tools.prepare_import_upload({
    filename: "a.flac",
    byteSize: 4,
  });
  await tools.finish_import_upload({
    sourceId: sourceId as never,
    sourceFileId: sourceFileId as never,
  });
  expect(
    await tools.commit_import({
      sourceId: sourceId as never,
      sourceFileIds: [sourceFileId as never],
    }),
  ).toMatchObject({
    value: {
      job: {
        status: "queued",
      },
    },
    isError: false,
  });
  expect(requests.map(({ path }) => path)).toEqual([
    "/uploads",
    `/uploads/${sourceId}/${sourceFileId}/complete`,
    `/uploads/${sourceId}/commit`,
  ]);
  // The server infers upload kind from the file extension and restricts media types to known formats.
  expect(requests[0]?.body).toEqual({ filename: "a.flac", byteSize: 4, kind: "audio" });
  expect(requests[2]?.body).toEqual({
    sourceFileIds: [sourceFileId],
    transcode: "cloud",
  });
});

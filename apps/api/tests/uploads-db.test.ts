import { readFileSync } from "node:fs";

import { expect, it } from "vite-plus/test";

import { openAccountsDb } from "./d1-fixtures.ts";

const uploadQuery = (name: string) =>
  readFileSync(new URL("../src/accounts-db/uploads/" + name + ".sql", import.meta.url), "utf8");

it("keeps a digest first declared on completion for the transcoder to check", () => {
  const db = openAccountsDb();
  db.exec(`
    INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
      VALUES ('u','alice','Alice','u',1,1,1);
  `);
  const insert = db.prepare(uploadQuery("insert-upload"));
  const declare = db.prepare(uploadQuery("declare-upload-sha256"));
  const stage = (sourceFileId: string, expectedSha256: string | null) =>
    insert.run({
      sourceFileId,
      userId: "u",
      sourceId: "s",
      objectKey: "users/u/sources/s/" + sourceFileId,
      uploadId: null,
      filename: sourceFileId + ".flac",
      kind: "audio",
      mediaType: "audio/flac",
      byteSize: 4,
      expectedSha256,
      imageOwner: null,
      cueBinding: null,
      attachment: null,
      textEncoding: null,
      now: 1,
    });
  stage("late", null);
  stage("early", "a".repeat(64));
  declare.run({ expectedSha256: "b".repeat(64), sourceFileId: "late", userId: "u" });
  // One declared on staging stays what the file is checked against.
  declare.run({ expectedSha256: "c".repeat(64), sourceFileId: "early", userId: "u" });
  expect(
    db
      .prepare("SELECT source_file_id AS id, expected_sha256 AS sha256 FROM uploads ORDER BY id")
      .all(),
  ).toEqual([
    { id: "early", sha256: "a".repeat(64) },
    { id: "late", sha256: "b".repeat(64) },
  ]);
  db.close();
});

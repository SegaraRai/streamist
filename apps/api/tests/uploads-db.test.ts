import { readFileSync } from "node:fs";

import { expect, it } from "vite-plus/test";

import { openAccountsDb } from "./d1-fixtures.ts";

const uploadQuery = (name: string) =>
  readFileSync(new URL("../src/accounts-db/uploads/" + name + ".sql", import.meta.url), "utf8");

it("persists a SHA-256 first declared on upload completion without overwriting a staged digest", () => {
  const db = openAccountsDb();
  db.exec(`
    INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at,is_owner)
      VALUES ('u','alice','Alice','u',1,1,1);
  `);
  db.prepare(uploadQuery("insert-upload-source")).run({
    userId: "u",
    sourceId: "s",
  });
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

it("prunes empty upload sources and committed sources past the retention window", () => {
  const db = openAccountsDb();
  db.exec(`
    INSERT INTO users(id,username,display_name,durable_object_name,created_at,updated_at)
      VALUES ('u','alice','Alice','u',1,1), ('v','bob','Bob','v',1,1);
    INSERT INTO upload_sources(user_id,id,committed_at) VALUES
      ('u','old',10), ('u','recent',30), ('u','busy',10), ('u','waiting',NULL), ('u','empty',NULL),
      ('v','empty',NULL);
  `);
  const insert = db.prepare(
    `INSERT INTO uploads(source_file_id,user_id,source_id,object_key,filename,kind,media_type,
       byte_size,created_at,last_activity_at,completed_at) VALUES (?1,?2,?3,?1,'f','audio','m',1,1,1,?4)`,
  );
  insert.run("f1", "u", "old", 5);
  insert.run("f2", "u", "recent", 5);
  insert.run("f3", "u", "busy", 5);
  insert.run("f4", "u", "busy", null);
  insert.run("f5", "u", "waiting", 5);
  // Another account may use the same ID for an import of its own.
  insert.run("f6", "v", "empty", 5);
  db.prepare("INSERT INTO upload_parts VALUES ('f1',1,'etag',1)").run();
  db.prepare(uploadQuery("forget-finished-sources")).run({ committedBefore: 20 });
  expect(
    db.prepare("SELECT user_id || ' ' || id AS id FROM upload_sources ORDER BY 1").all(),
  ).toEqual(["u busy", "u recent", "u waiting", "v empty"].map((id) => ({ id })));
  expect(db.prepare("SELECT source_file_id AS id FROM uploads ORDER BY 1").all()).toEqual(
    ["f2", "f3", "f4", "f5", "f6"].map((id) => ({ id })),
  );
  expect(db.prepare("SELECT * FROM upload_parts").all()).toEqual([]);
  db.close();
});

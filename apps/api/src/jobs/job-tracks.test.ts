import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import { trackSourceIndex } from "./job-tracks.ts";

it("resolves a CUE job by source identity and returns current live tracks once in play order", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`
      CREATE TABLE job_items(job_id TEXT, payload TEXT);
      CREATE INDEX job_items_job ON job_items(job_id);
      CREATE TABLE source_files(source_file_id TEXT PRIMARY KEY, source_id TEXT, filename TEXT);
      CREATE TABLE entities(entity_type TEXT, entity_id TEXT, payload TEXT, deleted INTEGER DEFAULT 0, revision INTEGER DEFAULT 1, PRIMARY KEY(entity_type, entity_id));
      INSERT INTO source_files VALUES ('a','one','CD.flac'),('b','two','CD.flac');
      INSERT INTO job_items VALUES ('j','{"sourceFileId":"a"}'),('j','{"sourceFileId":"a"}'),('k','{"sourceFileId":"b"}');
      INSERT INTO entities(entity_type,entity_id,payload) VALUES
        ('sourceFile','a','{}'),('sourceFile','b','{}'),
        ('track','x','{"sourceFileId":"a","albumId":"album","trackNumber":2}'),
        ('track','y','{"sourceFileId":"a","albumId":"album","trackNumber":1}'),
        ('track','z','{"sourceFileId":"b","albumId":"other","trackNumber":1}');
    `);
    db.exec(trackSourceIndex);
    const importedTracksQuery = readFileSync(
      new URL("../library/queries/jobs/list-job-tracks.sql", import.meta.url),
      "utf8",
    );
    const plan = db.prepare("EXPLAIN QUERY PLAN " + importedTracksQuery).all({ jobId: "j" });
    expect(
      plan.some((row) =>
        String(row.detail).includes("SEARCH track USING INDEX tracks_by_source_file"),
      ),
    ).toBe(true);
    const query = db.prepare(importedTracksQuery);
    expect(query.all({ jobId: "j" }).map((row) => row.trackId)).toEqual(["y", "x"]);
    db.exec(`UPDATE entities SET deleted=1 WHERE entity_id='x';
      UPDATE entities SET payload=json_set(payload,'$.albumId','moved'), revision=3 WHERE entity_id='y';`);
    expect(query.all({ jobId: "j" })).toEqual([
      { sourceId: "one", sourceFileId: "a", trackId: "y", albumId: "moved", revision: 3 },
    ]);
    db.exec("UPDATE entities SET deleted=1 WHERE entity_id='a'");
    expect(query.all({ jobId: "j" })).toEqual([]);
    expect(query.all({ jobId: "unknown" })).toEqual([]);
  } finally {
    db.close();
  }
});

import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { expect, it } from "vite-plus/test";

import type { LibraryDurableObject } from "./durable-object.ts";
import { migrate } from "./migrate.ts";

it("resolves a CUE job by source identity and returns current live tracks once in play order", () => {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  try {
    migrate({
      sql: {
        exec: (sql: string) =>
          sql.trimStart().startsWith("SELECT") ? db.prepare(sql).all() : (db.exec(sql), []),
      },
    } as unknown as LibraryDurableObject);
    const track = db.prepare(
      `INSERT INTO tracks(id, album_id, source_file_id, title, disc_number, track_number,
          duration_ms, cue_flags_json, created_at)
        VALUES (?, ?, ?, '', 1, ?, 1, '[]', '')`,
    );
    db.exec(`
      INSERT INTO records(id, type, revision, updated_at)
        VALUES ('a', 'sourceFile', 1, 1), ('b', 'sourceFile', 1, 1),
          ('x', 'track', 1, 1), ('y', 'track', 1, 1), ('z', 'track', 1, 1);
      INSERT INTO source_files(id, source_id, kind, filename, media_type, byte_size, created_at)
        VALUES ('a', 'one', 'audio', 'CD.flac', '', 1, ''), ('b', 'two', 'audio', 'CD.flac', '', 1, '');
      INSERT INTO job_items(item_id, job_id, payload, status, attempt, updated_at)
        VALUES ('1', 'j', '{"sourceFileId":"a"}', 'succeeded', 1, 1),
          ('2', 'j', '{"sourceFileId":"a"}', 'succeeded', 1, 1),
          ('3', 'k', '{"sourceFileId":"b"}', 'succeeded', 1, 1);
    `);
    track.run("x", "album", "a", 2);
    track.run("y", "album", "a", 1);
    track.run("z", "other", "b", 1);
    const importedTracksQuery = readFileSync(
      new URL("./queries/jobs/list-job-tracks.sql", import.meta.url),
      "utf8",
    );
    const plan = db.prepare("EXPLAIN QUERY PLAN " + importedTracksQuery).all({ jobId: "j" });
    expect(
      plan.some((row) =>
        String(row.detail).includes("SEARCH track USING INDEX tracks_source_file"),
      ),
    ).toBe(true);
    const query = db.prepare(importedTracksQuery);
    expect(query.all({ jobId: "j" }).map((row) => row.trackId)).toEqual(["y", "x"]);
    db.exec(`
      DELETE FROM tracks WHERE id = 'x';
      UPDATE tracks SET album_id = 'moved' WHERE id = 'y';
      UPDATE records SET revision = 3 WHERE id = 'y';
    `);
    expect(query.all({ jobId: "j" })).toEqual([
      { sourceId: "one", sourceFileId: "a", trackId: "y", albumId: "moved", revision: 3 },
    ]);
    expect(query.all({ jobId: "unknown" })).toEqual([]);
  } finally {
    db.close();
  }
});

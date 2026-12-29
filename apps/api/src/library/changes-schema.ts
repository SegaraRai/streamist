/** Public entity types exposed to clients, matching `records.type`. */
const PUBLIC_TYPES = "'album', 'artist', 'attachment', 'image', 'playlist', 'tag', 'track'";

/**
 * Assigns the next sequence numbers in `entity_changes` to the entities selected by `ids`. Every
 * write must bump the sequence—even for the most recently modified entity—because a replica may
 * have synced in between.
 */
const mark = (ids: string) => `
    UPDATE entity_changes SET seq = latest.seq + changed.place
      FROM (SELECT MAX(seq) AS seq FROM entity_changes) AS latest,
        (SELECT id, ROW_NUMBER() OVER () AS place FROM (${ids})) AS changed
      WHERE entity_changes.id = changed.id;
    INSERT INTO entity_changes(id)
      SELECT changed.id FROM (${ids}) AS changed
      WHERE changed.id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM entity_changes AS known WHERE known.id = changed.id);`;

const trigger = (name: string, event: string, ...marked: string[]) => `
  CREATE TRIGGER changes_${name} ${event}
  BEGIN${marked.map(mark).join("")}
  END;`;

const one = (id: string) => `SELECT ${id} AS id`;
const owner = (row: "NEW" | "OLD") =>
  one(`COALESCE(${row}.album_id, ${row}.artist_id, ${row}.playlist_id)`);
/** Selects an image and the entity that uses it as artwork. */
const imageOf = (row: "NEW" | "OLD") =>
  `SELECT ${row}.image_id AS id
    UNION SELECT COALESCE(album_id, artist_id, playlist_id) FROM images WHERE id = ${row}.image_id`;

/**
 * Tracks changed entities ordered by their most recent modification sequence. Replicas persist
 * their last synced cursor and request subsequent changes regardless of how far behind they are.
 *
 * Populated by triggers so no write is missed, including updates to related rows surfaced on an
 * entity (such as a track's source file or analysis). Deleted entities retain a tombstone row,
 * matching `records`.
 */
export const ENTITY_CHANGES_MIGRATION = `
  CREATE TABLE entity_changes (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE
  );
  INSERT INTO entity_changes(id)
    SELECT id FROM records WHERE deleted = 0 AND type IN (${PUBLIC_TYPES}) ORDER BY revision, id;
${[
  trigger(
    "record_inserted",
    `AFTER INSERT ON records WHEN NEW.type IN (${PUBLIC_TYPES})`,
    one("NEW.id"),
  ),
  trigger(
    "record_updated",
    `AFTER UPDATE ON records WHEN NEW.type IN (${PUBLIC_TYPES})`,
    one("NEW.id"),
  ),
  trigger(
    "file_updated",
    "AFTER UPDATE ON source_files",
    `SELECT id FROM tracks WHERE source_file_id = NEW.id
      UNION SELECT id FROM images WHERE source_file_id = NEW.id
      UNION SELECT id FROM attachments WHERE source_file_id = NEW.id
      UNION SELECT track.id FROM source_files AS file
        JOIN tracks AS track ON track.source_file_id = file.id
        WHERE file.cue_sheet_file_id = NEW.id`,
  ),
  trigger("audio_inserted", "AFTER INSERT ON audio_variants", one("NEW.track_id")),
  trigger(
    "audio_updated",
    "AFTER UPDATE ON audio_variants",
    `${one("NEW.track_id")} UNION ${one("OLD.track_id")}`,
  ),
  trigger("audio_deleted", "AFTER DELETE ON audio_variants", one("OLD.track_id")),
  trigger("image_inserted", "AFTER INSERT ON images", owner("NEW")),
  trigger(
    "image_updated",
    "AFTER UPDATE ON images",
    `${one("NEW.id")} UNION ${owner("NEW")} UNION ${owner("OLD")}`,
  ),
  trigger("image_deleted", "AFTER DELETE ON images", owner("OLD")),
  trigger("rendition_inserted", "AFTER INSERT ON image_variants", imageOf("NEW")),
  trigger("rendition_updated", "AFTER UPDATE ON image_variants", imageOf("NEW"), imageOf("OLD")),
  trigger("rendition_deleted", "AFTER DELETE ON image_variants", imageOf("OLD")),
  trigger("track_measured", "AFTER INSERT ON track_analysis", one("NEW.track_id")),
  trigger("track_remeasured", "AFTER UPDATE ON track_analysis", one("NEW.track_id")),
  trigger("album_measured", "AFTER INSERT ON album_analysis", one("NEW.album_id")),
  trigger("album_remeasured", "AFTER UPDATE ON album_analysis", one("NEW.album_id")),
  trigger("album_unmeasured", "AFTER DELETE ON album_analysis", one("OLD.album_id")),
  // Deleting a track removes its playlist entries, so affected playlists must be recorded before the delete.
  trigger(
    "track_deleted",
    "BEFORE DELETE ON tracks",
    "SELECT DISTINCT playlist_id AS id FROM playlist_entries WHERE track_id = OLD.id",
  ),
].join("")}
`;

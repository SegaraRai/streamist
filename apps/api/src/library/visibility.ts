import type { Profile } from "@streamist/core/library";

import type { LibraryDurableObject } from "./durable-object.ts";

const ruleOf = (type: "album" | "playlist" | "track", id: string) => `(
      SELECT effect FROM profile_visibility_rules
      WHERE profile_id = ?1 AND subject_type = '${type}' AND subject_id = ${id}
    )`;

const taggedBy = (table: "album_tags" | "track_tags", owner: "album_id" | "track_id", id: string) =>
  `SELECT rule.effect FROM ${table} AS tagged
        JOIN profile_visibility_rules AS rule
          ON rule.profile_id = ?1 AND rule.subject_type = 'tag' AND rule.subject_id = tagged.tag_id
        WHERE tagged.${owner} = ${id}`;

/**
 * What a profile sees, as `projectProfileVisibility` decides it: the rule of the track, else of its
 * album, else of its tags, where an exclusion wins ('exclude' sorts first), else the profile's
 * default. `?1` is the profile, and `?2` the effect of its default.
 */
const VISIBLE = `
  visible_tracks AS MATERIALIZED (
    SELECT track.id, track.album_id FROM tracks AS track
    WHERE COALESCE(
      ${ruleOf("track", "track.id")},
      ${ruleOf("album", "track.album_id")},
      (SELECT MIN(effect) FROM (
        ${taggedBy("track_tags", "track_id", "track.id")}
        UNION ALL
        ${taggedBy("album_tags", "album_id", "track.album_id")}
      )),
      ?2
    ) = 'include'
  ),
  visible_albums AS MATERIALIZED (SELECT DISTINCT album_id AS id FROM visible_tracks),
  visible_playlists AS MATERIALIZED (
    SELECT id FROM playlists WHERE COALESCE(${ruleOf("playlist", "playlists.id")}, ?2) = 'include'
  ),
  visible_artists AS MATERIALIZED (
    SELECT credit.artist_id AS id FROM visible_tracks AS track
      JOIN track_credits AS credit ON credit.track_id = track.id
    UNION
    SELECT credit.artist_id FROM visible_albums AS album
      JOIN album_credits AS credit ON credit.album_id = album.id
  ),
  visible_tags AS (
    SELECT tagged.tag_id AS id FROM visible_tracks AS track
      JOIN track_tags AS tagged ON tagged.track_id = track.id
    UNION
    SELECT tagged.tag_id FROM visible_albums AS album
      JOIN album_tags AS tagged ON tagged.album_id = album.id
  ),
  visible_images AS (
    SELECT id FROM images
    WHERE album_id IN (SELECT id FROM visible_albums)
      OR artist_id IN (SELECT id FROM visible_artists)
      OR playlist_id IN (SELECT id FROM visible_playlists)
  ),
  visible_attachments AS (
    SELECT id FROM attachments WHERE album_id IN (SELECT id FROM visible_albums)
  )`;

const values = ({ id, defaultVisibility }: Profile) =>
  [id, defaultVisibility === "visible" ? "include" : "exclude"] as const;

/**
 * Lists every entity that a managed profile sees and the number of its last change. Compound
 * queries are nested, because a Durable Object allows five parts in one.
 */
export function visibleEntities(
  lib: LibraryDurableObject,
  profile: Profile,
): { type: string; id: string; seq: number }[] {
  const part = (type: string) => `SELECT '${type}' AS type, id FROM visible_${type}s`;
  return lib.sql
    .exec<{ type: string; id: string; seq: number }>(
      `WITH ${VISIBLE}
      SELECT visible.type, visible.id, change.seq
      FROM (
        SELECT * FROM (${["album", "artist", "playlist", "tag"].map(part).join(" UNION ALL ")})
        UNION ALL
        SELECT * FROM (${["track", "image", "attachment"].map(part).join(" UNION ALL ")})
      ) AS visible
      JOIN entity_changes AS change ON change.id = visible.id`,
      ...values(profile),
    )
    .toArray();
}

/** Returns the tracks in these playlists that a managed profile sees. */
export function visiblePlaylistTracks(
  lib: LibraryDurableObject,
  profile: Profile,
  playlistIds: readonly string[],
): Set<string> {
  const rows = lib.sql.exec<{ id: string }>(
    `WITH ${VISIBLE}
    SELECT DISTINCT entry.track_id AS id
    FROM playlist_entries AS entry
    JOIN visible_tracks AS track ON track.id = entry.track_id
    WHERE entry.playlist_id IN (SELECT value FROM json_each(?3))`,
    ...values(profile),
    JSON.stringify(playlistIds),
  );
  return new Set(rows.toArray().map(({ id }) => id));
}

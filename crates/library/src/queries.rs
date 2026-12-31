// Written by `vp run fix` from the files in `queries/`; do not edit.

use rusqlite::{Connection, OptionalExtension, params};

/// `clear-credit.sql`
#[derive(Clone, Copy, Debug)]
pub struct ClearCredit {
    pub copy: i64,
}
impl ClearCredit {
    pub const SQL: &str = r#"DELETE FROM credit WHERE copy = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy])
    }
}

/// `clear-entity.sql`
#[derive(Clone, Copy, Debug)]
pub struct ClearEntity {
    pub copy: i64,
}
impl ClearEntity {
    pub const SQL: &str = r#"DELETE FROM entity WHERE copy = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy])
    }
}

/// `clear-hidden.sql`
#[derive(Clone, Copy, Debug)]
pub struct ClearHidden {
    pub copy: i64,
}
impl ClearHidden {
    pub const SQL: &str = r#"DELETE FROM hidden WHERE copy = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy])
    }
}

/// `clear-searched.sql`
#[derive(Clone, Copy, Debug)]
pub struct ClearSearched {
    pub copy: i64,
}
impl ClearSearched {
    pub const SQL: &str = r#"DELETE FROM searched WHERE copy = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy])
    }
}

/// `clear-tagged.sql`
#[derive(Clone, Copy, Debug)]
pub struct ClearTagged {
    pub copy: i64,
}
impl ClearTagged {
    pub const SQL: &str = r#"DELETE FROM tagged WHERE copy = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy])
    }
}

/// `count-album-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountAlbumTracks<'a> {
    pub copy: i64,
    pub album: &'a str,
}
impl CountAlbumTracks<'_> {
    pub const SQL: &str =
        r#"SELECT COUNT(*) AS tracks FROM item WHERE copy = ?1 AND type = 'track' AND owner = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<u32> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.album], |row| row.get(0))
    }
}

/// `count-artist-albums.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountArtistAlbums<'a> {
    pub copy: i64,
    pub artist: &'a str,
}
impl CountArtistAlbums<'_> {
    pub const SQL: &str = r#"SELECT COUNT(*) AS albums FROM credit CROSS JOIN item ON item.n = credit.owner
WHERE credit.copy = ?1 AND credit.artist = ?2 AND credit.performs
  AND item.type = 'album'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<u32> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.artist], |row| row.get(0))
    }
}

/// `count-artist-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountArtistTracks<'a> {
    pub copy: i64,
    pub artist: &'a str,
}
#[derive(Clone, Debug)]
pub struct CountArtistTracksRow {
    pub performed: u32,
    pub credited: u32,
}
impl CountArtistTracks<'_> {
    pub const SQL: &str = r#"SELECT COUNT(*) FILTER (WHERE performs) AS performed, COUNT(*) AS credited FROM (
  SELECT MAX(performs) AS performs FROM (
    SELECT item.n AS n, credit.performs AS performs
    FROM credit CROSS JOIN item ON item.n = credit.owner
    WHERE credit.copy = ?1 AND credit.artist = ?2 AND item.type = 'track'
    UNION ALL
    SELECT track.n, credit.performs
    FROM credit CROSS JOIN item AS album ON album.n = credit.owner
    CROSS JOIN item AS track
      ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
    WHERE credit.copy = ?1 AND credit.artist = ?2 AND album.type = 'album'
  ) GROUP BY n
)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<CountArtistTracksRow> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.artist], |row| {
                Ok(CountArtistTracksRow {
                    performed: row.get(0)?,
                    credited: row.get(1)?,
                })
            })
    }
}

/// `count-credits.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountCredits<'a> {
    pub copy: i64,
    pub artist: &'a str,
}
impl CountCredits<'_> {
    pub const SQL: &str =
        r#"SELECT COUNT(*) AS credits FROM credit WHERE copy = ?1 AND artist = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<u32> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.artist], |row| row.get(0))
    }
}

/// `count-playlist-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountPlaylistTracks<'a> {
    pub copy: i64,
    pub playlist: &'a str,
}
impl CountPlaylistTracks<'_> {
    pub const SQL: &str = r#"SELECT COUNT(*) AS tracks FROM entry
CROSS JOIN entity ON entity.copy = ?1 AND entity.id = entry.track
WHERE entry.playlist = (SELECT n FROM entity WHERE copy = ?1 AND id = ?2)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<u32> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.playlist], |row| row.get(0))
    }
}

/// `count-tag-usage.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountTagUsage {
    pub copy: i64,
}
#[derive(Clone, Debug)]
pub struct CountTagUsageRow {
    pub tag: String,
    pub r#type: crate::Kind,
    pub items: u32,
}
impl CountTagUsage {
    pub const SQL: &str = r#"SELECT tagged.tag, item.type, COUNT(*) AS items FROM tagged
CROSS JOIN item ON item.n = tagged.owner WHERE tagged.copy = ?1 GROUP BY 1, 2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<CountTagUsageRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| {
                Ok(CountTagUsageRow {
                    tag: row.get(0)?,
                    r#type: row.get(1)?,
                    items: row.get(2)?,
                })
            })?
            .collect()
    }
}

/// `count-type.sql`
#[derive(Clone, Copy, Debug)]
pub struct CountType<'a> {
    pub copy: i64,
    pub r#type: &'a str,
}
impl CountType<'_> {
    pub const SQL: &str = r#"SELECT COUNT(*) AS items FROM item WHERE copy = ?1 AND type = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<u32> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.r#type], |row| row.get(0))
    }
}

/// `delete-credits.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteCredits {
    pub owner: i64,
}
impl DeleteCredits {
    pub const SQL: &str = r#"DELETE FROM credit WHERE owner = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.owner])
    }
}

/// `delete-entity.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteEntity<'a> {
    pub copy: i64,
    pub id: &'a str,
}
impl DeleteEntity<'_> {
    pub const SQL: &str = r#"DELETE FROM entity WHERE copy = ?1 AND id = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy, self.id])
    }
}

/// `delete-entries.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteEntries {
    pub playlist: i64,
}
impl DeleteEntries {
    pub const SQL: &str = r#"DELETE FROM entry WHERE playlist = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.playlist])
    }
}

/// `delete-tagged.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteTagged {
    pub owner: i64,
}
impl DeleteTagged {
    pub const SQL: &str = r#"DELETE FROM tagged WHERE owner = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.owner])
    }
}

/// `get-database-state.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetDatabaseState;
#[derive(Clone, Debug)]
pub struct GetDatabaseStateRow {
    pub others: i64,
    pub own: i64,
}
impl GetDatabaseState {
    pub const SQL: &str = r#"SELECT (SELECT data_version FROM pragma_data_version) AS others, total_changes() AS own"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<GetDatabaseStateRow> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![], |row| {
                Ok(GetDatabaseStateRow {
                    others: row.get(0)?,
                    own: row.get(1)?,
                })
            })
    }
}

/// `get-entity-number.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetEntityNumber<'a> {
    pub copy: i64,
    pub id: &'a str,
}
impl GetEntityNumber<'_> {
    pub const SQL: &str = r#"SELECT n FROM entity WHERE copy = ?1 AND id = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<i64>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.id], |row| row.get(0))
            .optional()
    }
}

/// `get-entity.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetEntity<'a> {
    pub copy: i64,
    pub id: &'a str,
}
impl GetEntity<'_> {
    pub const SQL: &str = r#"SELECT value FROM entity WHERE copy = ?1 AND id = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.id], |row| row.get(0))
            .optional()
    }
}

/// `get-listed-entity.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetListedEntity<'a> {
    pub shown: &'a str,
    pub copy: i64,
    pub id: &'a str,
}
impl GetListedEntity<'_> {
    pub const SQL: &str = r#"SELECT IIF(item.type = 'playlist' AND item.id IS NOT ?1,
  json_set(entity.value, '$.entries', json('[]')), entity.value) AS value
FROM entity CROSS JOIN item USING (n) WHERE entity.copy = ?2 AND entity.id = ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.shown, self.copy, self.id], |row| row.get(0))
            .optional()
    }
}

/// `get-place.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetPlace {
    pub n: i64,
}
#[derive(Clone, Debug)]
pub struct GetPlaceRow {
    pub r#type: crate::Kind,
    pub id: String,
    pub listed_by: Option<String>,
    pub disc: i64,
    pub number: i64,
}
impl GetPlace {
    pub const SQL: &str = r#"SELECT type, id,
  CASE type WHEN 'track' THEN owner WHEN 'album' THEN created ELSE sort_key END AS listed_by,
  COALESCE(disc, 0) AS disc, COALESCE(number, 0) AS number
FROM item WHERE n = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<GetPlaceRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.n], |row| {
                Ok(GetPlaceRow {
                    r#type: row.get(0)?,
                    id: row.get(1)?,
                    listed_by: row.get(2)?,
                    disc: row.get(3)?,
                    number: row.get(4)?,
                })
            })
            .optional()
    }
}

/// `get-start-time.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetStartTime {
    pub copy: i64,
}
impl GetStartTime {
    pub const SQL: &str = r#"SELECT MAX(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), COALESCE(MAX(created), '')) AS started_at
FROM item WHERE copy = ?1 AND type = 'track'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<String> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy], |row| row.get(0))
    }
}

/// `get-type.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetType<'a> {
    pub copy: i64,
    pub id: &'a str,
}
impl GetType<'_> {
    pub const SQL: &str = r#"SELECT item.type FROM entity CROSS JOIN item ON item.n = entity.n
WHERE entity.copy = ?1 AND entity.id = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.copy, self.id], |row| row.get(0))
            .optional()
    }
}

/// `get-value.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetValue {
    pub n: i64,
}
impl GetValue {
    pub const SQL: &str = r#"SELECT value FROM entity WHERE n = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.n], |row| row.get(0))
            .optional()
    }
}

/// `hide-entity.sql`
#[derive(Clone, Copy, Debug)]
pub struct HideEntity<'a> {
    pub copy: i64,
    pub id: &'a str,
}
impl HideEntity<'_> {
    pub const SQL: &str = r#"INSERT OR IGNORE INTO hidden (copy, id, value)
VALUES (?1, ?2, (SELECT value FROM entity WHERE copy = ?1 AND id = ?2))"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy, self.id])
    }
}

/// `insert-entry.sql`
#[derive(Clone, Copy, Debug)]
pub struct InsertEntry<'a> {
    pub playlist: i64,
    pub position: i64,
    pub track: &'a str,
}
impl InsertEntry<'_> {
    pub const SQL: &str = r#"INSERT INTO entry (playlist, position, track) VALUES (?1, ?2, ?3)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.playlist,
            self.position,
            self.track
        ])
    }
}

/// `list-album-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListAlbumTracks<'a> {
    pub copy: i64,
    pub album: &'a str,
    pub limit: i64,
    pub offset: i64,
}
impl ListAlbumTracks<'_> {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'track' AND owner = ?2
ORDER BY owner, disc, number, id LIMIT ?3 OFFSET ?4"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(
                params![self.copy, self.album, self.limit, self.offset],
                |row| row.get(0),
            )?
            .collect()
    }
}

/// `list-albums-before.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListAlbumsBefore<'a> {
    pub copy: i64,
    pub before: &'a str,
    pub offset: i64,
}
impl ListAlbumsBefore<'_> {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'album' AND created < ?2
ORDER BY created DESC, id DESC LIMIT -1 OFFSET ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.before, self.offset], |row| {
                row.get(0)
            })?
            .collect()
    }
}

/// `list-albums-of.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListAlbumsOf<'a> {
    pub tracks: &'a str,
    pub copy: i64,
}
impl ListAlbumsOf<'_> {
    pub const SQL: &str = r#"SELECT DISTINCT item.owner AS id FROM json_each(?1) AS asked
CROSS JOIN entity ON entity.copy = ?2 AND entity.id = asked.value
CROSS JOIN item ON item.n = entity.n WHERE item.owner IS NOT NULL"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.tracks, self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-albums-to-sort.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListAlbumsToSort {
    pub copy: i64,
}
#[derive(Clone, Debug)]
pub struct ListAlbumsToSortRow {
    pub id: String,
    pub created: String,
    pub title: String,
    pub artist: String,
    pub released: String,
}
impl ListAlbumsToSort {
    pub const SQL: &str = r#"SELECT item.id, item.created,
  COALESCE(json_extract(entity.value, '$.sortTitle'), json_extract(entity.value, '$.title'), '') AS title,
  COALESCE(json_extract(artist.value, '$.sortName'), json_extract(artist.value, '$.name'), '') AS artist,
  COALESCE(SUBSTR(
    json_extract(entity.value, '$.releaseDate.value'), 1,
    CASE json_extract(entity.value, '$.releaseDate.precision') WHEN 'year' THEN 4 WHEN 'month' THEN 7 ELSE 10 END
  ), '') AS released
FROM item CROSS JOIN entity USING (n)
LEFT JOIN entity AS artist ON artist.copy = item.copy AND artist.id = (
  SELECT json_extract(credit.value, '$.artistId')
  FROM json_each(entity.value, '$.credits') AS credit
  WHERE COALESCE(json_extract(credit.value, '$.role'), 'primary') = 'primary'
  ORDER BY credit.key LIMIT 1
)
WHERE item.copy = ?1 AND item.type = 'album'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListAlbumsToSortRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| {
                Ok(ListAlbumsToSortRow {
                    id: row.get(0)?,
                    created: row.get(1)?,
                    title: row.get(2)?,
                    artist: row.get(3)?,
                    released: row.get(4)?,
                })
            })?
            .collect()
    }
}

/// `list-albums.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListAlbums {
    pub copy: i64,
    pub limit: i64,
    pub offset: i64,
}
impl ListAlbums {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'album'
ORDER BY created DESC, id DESC LIMIT ?2 OFFSET ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.limit, self.offset], |row| {
                row.get(0)
            })?
            .collect()
    }
}

/// `list-artist-albums.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListArtistAlbums<'a> {
    pub copy: i64,
    pub artist: &'a str,
}
impl ListArtistAlbums<'_> {
    pub const SQL: &str = r#"SELECT item.id FROM credit CROSS JOIN item ON item.n = credit.owner
WHERE credit.copy = ?1 AND credit.artist = ?2 AND item.type = 'album'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.artist], |row| row.get(0))?
            .collect()
    }
}

/// `list-artist-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListArtistTracks<'a> {
    pub copy: i64,
    pub artist: &'a str,
    pub limit: i64,
    pub offset: i64,
}
impl ListArtistTracks<'_> {
    pub const SQL: &str = r#"SELECT item.id FROM item WHERE item.n IN (
  SELECT owner FROM credit WHERE copy = ?1 AND artist = ?2
  UNION ALL
  SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
  CROSS JOIN item AS track
    ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
  WHERE credit.copy = ?1 AND credit.artist = ?2 AND album.type = 'album'
) AND item.type = 'track'
ORDER BY owner, disc, number, id LIMIT ?3 OFFSET ?4"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(
                params![self.copy, self.artist, self.limit, self.offset],
                |row| row.get(0),
            )?
            .collect()
    }
}

/// `list-attached.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListAttached<'a> {
    pub copy: i64,
    pub owner: &'a str,
}
impl ListAttached<'_> {
    pub const SQL: &str =
        r#"SELECT id FROM item WHERE copy = ?1 AND type IN ('attachment', 'image') AND owner = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.owner], |row| row.get(0))?
            .collect()
    }
}

/// `list-by-name.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListByName<'a> {
    pub copy: i64,
    pub r#type: &'a str,
    pub limit: i64,
    pub offset: i64,
}
impl ListByName<'_> {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = ?2 AND sort_key IS NOT NULL
ORDER BY sort_key, id LIMIT ?3 OFFSET ?4"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(
                params![self.copy, self.r#type, self.limit, self.offset],
                |row| row.get(0),
            )?
            .collect()
    }
}

/// `list-contents.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListContents<'a> {
    pub ids: &'a str,
    pub copy: i64,
}
impl ListContents<'_> {
    pub const SQL: &str = r#"WITH
  asked AS MATERIALIZED (SELECT value AS id FROM json_each(?1)),
  asked_items AS MATERIALIZED (
    SELECT item.* FROM asked CROSS JOIN entity ON entity.copy = ?2 AND entity.id = asked.id
    CROSS JOIN item ON item.n = entity.n
  ),
  tracks AS MATERIALIZED (
    SELECT n, owner FROM asked_items WHERE type = 'track'
    UNION SELECT item.n, item.owner FROM asked_items AS album
      CROSS JOIN item ON item.copy = ?2 AND item.type = 'track' AND item.owner = album.id
      WHERE album.type = 'album'
    UNION SELECT item.n, item.owner FROM asked
      CROSS JOIN credit ON credit.copy = ?2 AND credit.artist = asked.id
      CROSS JOIN item ON item.n = credit.owner WHERE item.type = 'track'
    UNION SELECT item.n, item.owner FROM asked_items AS playlist
      CROSS JOIN entry ON entry.playlist = playlist.n
      CROSS JOIN entity ON entity.copy = ?2 AND entity.id = entry.track
      CROSS JOIN item ON item.n = entity.n WHERE playlist.type = 'playlist'
  ),
  albums AS MATERIALIZED (
    SELECT id FROM asked_items WHERE type = 'album'
    UNION SELECT owner FROM tracks WHERE owner IS NOT NULL
  ),
  owners AS MATERIALIZED (SELECT id FROM asked UNION SELECT id FROM albums)
SELECT entity.id FROM tracks CROSS JOIN entity USING (n)
UNION SELECT id FROM albums
UNION SELECT credit.artist FROM tracks CROSS JOIN credit ON credit.owner = tracks.n
UNION SELECT credit.artist FROM albums
  CROSS JOIN entity ON entity.copy = ?2 AND entity.id = albums.id
  CROSS JOIN credit ON credit.owner = entity.n
UNION SELECT item.id FROM owners
  CROSS JOIN item ON item.copy = ?2 AND item.type = 'image' AND item.owner = owners.id
UNION SELECT item.id FROM albums
  CROSS JOIN item ON item.copy = ?2 AND item.type = 'attachment' AND item.owner = albums.id"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.ids, self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-context-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListContextTracks<'a> {
    pub copy: i64,
    pub started_at: &'a str,
}
impl ListContextTracks<'_> {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'track' AND owner IS NOT NULL
  AND unixepoch(created, 'subsec') <= unixepoch(?2, 'subsec')
ORDER BY owner, disc, number, id"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.started_at], |row| row.get(0))?
            .collect()
    }
}

/// `list-held.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListHeld {
    pub copy: i64,
}
impl ListHeld {
    pub const SQL: &str = r#"SELECT id FROM entity WHERE copy = ?1
  AND id NOT IN (SELECT id FROM hidden WHERE copy = ?1)
UNION ALL SELECT id FROM hidden WHERE copy = ?1 AND value IS NOT NULL"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-ids-of-type.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListIdsOfType<'a> {
    pub ids: &'a str,
    pub copy: i64,
    pub r#type: &'a str,
}
impl ListIdsOfType<'_> {
    pub const SQL: &str = r#"SELECT DISTINCT entity.id FROM json_each(?1) AS asked
CROSS JOIN entity ON entity.copy = ?2 AND entity.id = asked.value
CROSS JOIN item ON item.n = entity.n WHERE item.type = ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.ids, self.copy, self.r#type], |row| row.get(0))?
            .collect()
    }
}

/// `list-named.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListNamed<'a> {
    pub ids: &'a str,
    pub copy: i64,
}
impl ListNamed<'_> {
    pub const SQL: &str = r#"SELECT credit.artist AS id FROM json_each(?1) AS asked CROSS JOIN item ON item.n =
  (SELECT n FROM entity WHERE copy = ?2 AND id = asked.value)
CROSS JOIN credit ON credit.owner = item.n
UNION
SELECT tagged.tag FROM json_each(?1) AS asked CROSS JOIN tagged ON tagged.owner =
  (SELECT n FROM entity WHERE copy = ?2 AND id = asked.value)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.ids, self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-names.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListNames<'a> {
    pub copy: i64,
    pub r#type: &'a str,
}
#[derive(Clone, Debug)]
pub struct ListNamesRow {
    pub id: String,
    pub title: String,
    pub aliases: String,
}
impl ListNames<'_> {
    pub const SQL: &str = r#"SELECT item.id,
  COALESCE(json_extract(entity.value, '$.title'), json_extract(entity.value, '$.name'), '') AS title,
  COALESCE(json_extract(entity.value, '$.aliases'), '[]') AS aliases
FROM item CROSS JOIN entity USING (n)
WHERE item.copy = ?1 AND item.type = ?2 ORDER BY item.id"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListNamesRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.r#type], |row| {
                Ok(ListNamesRow {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    aliases: row.get(2)?,
                })
            })?
            .collect()
    }
}

/// `list-pending.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListPending {
    pub copy: i64,
}
#[derive(Clone, Debug)]
pub struct ListPendingRow {
    pub id: String,
    pub value: Option<String>,
}
impl ListPending {
    pub const SQL: &str = r#"SELECT hidden.id, entity.value FROM hidden
LEFT JOIN entity ON entity.copy = hidden.copy AND entity.id = hidden.id
WHERE hidden.copy = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListPendingRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| {
                Ok(ListPendingRow {
                    id: row.get(0)?,
                    value: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `list-performed-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListPerformedTracks<'a> {
    pub copy: i64,
    pub artist: &'a str,
    pub started_at: &'a str,
}
impl ListPerformedTracks<'_> {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'track' AND owner IS NOT NULL
  AND item.n IN (
    SELECT owner FROM credit WHERE copy = ?1 AND artist = ?2 AND performs
    UNION ALL
    SELECT track.n FROM credit CROSS JOIN item AS album ON album.n = credit.owner
    CROSS JOIN item AS track
      ON track.copy = ?1 AND track.type = 'track' AND track.owner = album.id
    WHERE credit.copy = ?1 AND credit.artist = ?2 AND credit.performs
      AND album.type = 'album'
  ) AND unixepoch(created, 'subsec') <= unixepoch(?3, 'subsec')
ORDER BY owner, disc, number, id"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.artist, self.started_at], |row| {
                row.get(0)
            })?
            .collect()
    }
}

/// `list-playlist-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListPlaylistTracks<'a> {
    pub copy: i64,
    pub playlist: &'a str,
    pub limit: i64,
    pub offset: i64,
}
impl ListPlaylistTracks<'_> {
    pub const SQL: &str = r#"SELECT item.id FROM entry CROSS JOIN entity ON entity.copy = ?1 AND entity.id = entry.track
CROSS JOIN item ON item.n = entity.n
WHERE entry.playlist = (SELECT n FROM entity WHERE copy = ?1 AND id = ?2)
ORDER BY entry.position LIMIT ?3 OFFSET ?4"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(
                params![self.copy, self.playlist, self.limit, self.offset],
                |row| row.get(0),
            )?
            .collect()
    }
}

/// `list-playlists-with.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListPlaylistsWith<'a> {
    pub tracks: &'a str,
    pub copy: i64,
}
impl ListPlaylistsWith<'_> {
    pub const SQL: &str = r#"SELECT DISTINCT item.id FROM json_each(?1) AS asked
CROSS JOIN entry ON entry.track = asked.value
CROSS JOIN item ON item.n = entry.playlist WHERE item.copy = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.tracks, self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-recent.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListRecent<'a> {
    pub copy: i64,
    pub r#type: &'a str,
    pub limit: i64,
    pub offset: i64,
}
impl ListRecent<'_> {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = ?2
ORDER BY updated DESC, id DESC LIMIT ?3 OFFSET ?4"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(
                params![self.copy, self.r#type, self.limit, self.offset],
                |row| row.get(0),
            )?
            .collect()
    }
}

/// `list-referring.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListReferring<'a> {
    pub ids: &'a str,
    pub copy: i64,
}
impl ListReferring<'_> {
    pub const SQL: &str = r#"WITH
  asked AS MATERIALIZED (SELECT value AS id FROM json_each(?1)),
  owned AS MATERIALIZED (
    SELECT item.id FROM asked CROSS JOIN item
      ON item.copy = ?2 AND item.type IN ('attachment', 'track') AND item.owner = asked.id
  )
SELECT id FROM owned
UNION SELECT item.id FROM asked CROSS JOIN tagged ON tagged.copy = ?2 AND tagged.tag = asked.id
  CROSS JOIN item ON item.n = tagged.owner
UNION SELECT item.id FROM (SELECT id FROM asked UNION SELECT id FROM owned) AS listed
  CROSS JOIN entry ON entry.track = listed.id
  CROSS JOIN item ON item.n = entry.playlist WHERE item.copy = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.ids, self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-shown-with.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListShownWith<'a> {
    pub changed: &'a str,
    pub copy: i64,
}
#[derive(Clone, Debug)]
pub struct ListShownWithRow {
    pub n: i64,
    pub r#type: String,
}
impl ListShownWith<'_> {
    pub const SQL: &str = r#"WITH changed AS MATERIALIZED (
  SELECT item.n, item.type, item.id FROM json_each(?1) CROSS JOIN item ON item.n = value
)
SELECT n, type FROM changed WHERE type IN ('album', 'artist', 'playlist', 'track')
UNION
SELECT item.n, item.type FROM changed
CROSS JOIN credit ON credit.copy = ?2 AND credit.artist = changed.id
CROSS JOIN item ON item.n = credit.owner WHERE changed.type = 'artist'
UNION
SELECT item.n, item.type FROM changed
CROSS JOIN item ON item.copy = ?2 AND item.type = 'track' AND item.owner = changed.id
WHERE changed.type = 'album'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListShownWithRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.changed, self.copy], |row| {
                Ok(ListShownWithRow {
                    n: row.get(0)?,
                    r#type: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `list-tag-names.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListTagNames {
    pub copy: i64,
}
#[derive(Clone, Debug)]
pub struct ListTagNamesRow {
    pub id: String,
    pub name: String,
}
impl ListTagNames {
    pub const SQL: &str = r#"SELECT entity.id, json_extract(entity.value, '$.name') AS name FROM item
CROSS JOIN entity USING (n) WHERE item.copy = ?1 AND item.type = 'tag'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListTagNamesRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| {
                Ok(ListTagNamesRow {
                    id: row.get(0)?,
                    name: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `list-tags.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListTags {
    pub copy: i64,
}
impl ListTags {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'tag'"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| row.get(0))?
            .collect()
    }
}

/// `list-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListTracks {
    pub copy: i64,
    pub limit: i64,
    pub offset: i64,
}
impl ListTracks {
    pub const SQL: &str = r#"SELECT id FROM item WHERE copy = ?1 AND type = 'track' AND owner IS NOT NULL
ORDER BY owner, disc, number, id LIMIT ?2 OFFSET ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy, self.limit, self.offset], |row| {
                row.get(0)
            })?
            .collect()
    }
}

/// `put-credit.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutCredit<'a> {
    pub copy: i64,
    pub artist: &'a str,
    pub owner: i64,
    pub performs: bool,
}
impl PutCredit<'_> {
    pub const SQL: &str = r#"INSERT INTO credit (copy, artist, owner, performs) VALUES (?1, ?2, ?3, ?4)
ON CONFLICT DO UPDATE SET performs = MAX(performs, excluded.performs)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.copy,
            self.artist,
            self.owner,
            self.performs
        ])
    }
}

/// `put-entity.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutEntity<'a> {
    pub n: Option<i64>,
    pub copy: i64,
    pub id: &'a str,
    pub value: &'a str,
}
impl PutEntity<'_> {
    pub const SQL: &str = r#"INSERT INTO entity (n, copy, id, value) VALUES (?1, ?2, ?3, ?4)
ON CONFLICT (n) DO UPDATE SET value = excluded.value RETURNING n"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<i64> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.n, self.copy, self.id, self.value], |row| {
                row.get(0)
            })
    }
}

/// `put-item.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutItem<'a> {
    pub n: i64,
    pub copy: i64,
    pub r#type: &'a str,
    pub id: &'a str,
    pub owner: Option<&'a str>,
    pub disc: Option<i64>,
    pub number: Option<i64>,
    pub created: &'a str,
    pub updated: &'a str,
    pub sort_key: Option<&'a str>,
}
impl PutItem<'_> {
    pub const SQL: &str = r#"INSERT INTO item (n, copy, type, id, owner, disc, number, created, updated, sort_key)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
ON CONFLICT (n) DO UPDATE SET owner = excluded.owner, disc = excluded.disc,
  number = excluded.number, created = excluded.created,
  updated = excluded.updated, sort_key = excluded.sort_key"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.n,
            self.copy,
            self.r#type,
            self.id,
            self.owner,
            self.disc,
            self.number,
            self.created,
            self.updated,
            self.sort_key
        ])
    }
}

/// `put-searched.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutSearched<'a> {
    pub n: i64,
    pub copy: i64,
    pub folded: &'a str,
    pub letters: &'a str,
    pub readable: bool,
}
impl PutSearched<'_> {
    pub const SQL: &str = r#"INSERT OR REPLACE INTO searched (n, copy, folded, letters, readable)
VALUES (?1, ?2, ?3, ?4, ?5)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.n,
            self.copy,
            self.folded,
            self.letters,
            self.readable
        ])
    }
}

/// `put-tagged.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutTagged<'a> {
    pub copy: i64,
    pub tag: &'a str,
    pub owner: i64,
}
impl PutTagged<'_> {
    pub const SQL: &str = r#"INSERT OR IGNORE INTO tagged (copy, tag, owner) VALUES (?1, ?2, ?3)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.copy, self.tag, self.owner])
    }
}

/// `take-hidden.sql`
#[derive(Clone, Copy, Debug)]
pub struct TakeHidden {
    pub copy: i64,
}
#[derive(Clone, Debug)]
pub struct TakeHiddenRow {
    pub id: String,
    pub value: Option<String>,
}
impl TakeHidden {
    pub const SQL: &str = r#"DELETE FROM hidden WHERE copy = ?1 RETURNING id, value"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<TakeHiddenRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.copy], |row| {
                Ok(TakeHiddenRow {
                    id: row.get(0)?,
                    value: row.get(1)?,
                })
            })?
            .collect()
    }
}

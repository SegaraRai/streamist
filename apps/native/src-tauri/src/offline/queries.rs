// Written by `vp run fix` from the files in `queries/`; do not edit.

use rusqlite::{Connection, OptionalExtension, params};

/// `delete-copies.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteCopies<'a> {
    pub account: &'a str,
}
impl DeleteCopies<'_> {
    pub const SQL: &str = r#"DELETE FROM copy WHERE account = ?1 RETURNING n"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<i64>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.account], |row| row.get(0))?
            .collect()
    }
}

/// `delete-file.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteFile<'a> {
    pub account: &'a str,
    pub path: &'a str,
}
impl DeleteFile<'_> {
    pub const SQL: &str = r#"DELETE FROM file WHERE account = ?1 AND path = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account, self.path])
    }
}

/// `delete-opening.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteOpening;
impl DeleteOpening {
    pub const SQL: &str = r#"DELETE FROM opening"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![])
    }
}

/// `delete-play.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeletePlay<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
}
impl DeletePlay<'_> {
    pub const SQL: &str = r#"DELETE FROM play WHERE account = ?1 AND profile = ?2 AND id = ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account, self.profile, self.id])
    }
}

/// `delete-track-images.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteTrackImages<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub track: &'a str,
}
impl DeleteTrackImages<'_> {
    pub const SQL: &str =
        r#"DELETE FROM track_image WHERE account = ?1 AND profile = ?2 AND track = ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.profile,
            self.track
        ])
    }
}

/// `delete-track.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteTrack<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
}
impl DeleteTrack<'_> {
    pub const SQL: &str = r#"DELETE FROM track WHERE account = ?1 AND profile = ?2 AND id = ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account, self.profile, self.id])
    }
}

/// `delete-unbacked.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteUnbacked;
impl DeleteUnbacked {
    pub const SQL: &str = r#"DELETE FROM track WHERE queued IS NOT NULL OR NOT EXISTS (
  SELECT 1 FROM file WHERE file.account = track.account AND file.path = track.path)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![])
    }
}

/// `delete-waiting.sql`
#[derive(Clone, Copy, Debug)]
pub struct DeleteWaiting;
impl DeleteWaiting {
    pub const SQL: &str = r#"DELETE FROM track WHERE queued IS NOT NULL"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![])
    }
}

/// `end-open-plays.sql`
#[derive(Clone, Copy, Debug)]
pub struct EndOpenPlays;
impl EndOpenPlays {
    pub const SQL: &str = r#"UPDATE play SET open = 0 WHERE open"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![])
    }
}

/// `finish-step.sql`
#[derive(Clone, Copy, Debug)]
pub struct FinishStep<'a> {
    pub cursor: i64,
    pub seen: Option<&'a str>,
    pub more: bool,
    pub revision: i64,
    pub account: &'a str,
    pub profile: &'a str,
}
impl FinishStep<'_> {
    pub const SQL: &str = r#"UPDATE copy SET cursor = ?1, seen = COALESCE(?2, seen),
  revision = IIF(?3, revision, ?4), ready = IIF(?3, ready, 1)
WHERE account = ?5 AND profile = ?6"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.cursor,
            self.seen,
            self.more,
            self.revision,
            self.account,
            self.profile
        ])
    }
}

/// `forget-copy-name.sql`
#[derive(Clone, Copy, Debug)]
pub struct ForgetCopyName<'a> {
    pub account: &'a str,
    pub profile: &'a str,
}
impl ForgetCopyName<'_> {
    pub const SQL: &str = r#"UPDATE copy SET name = '' WHERE account = ?1 AND profile = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account, self.profile])
    }
}

/// `forget-opening.sql`
#[derive(Clone, Copy, Debug)]
pub struct ForgetOpening<'a> {
    pub account: &'a str,
}
impl ForgetOpening<'_> {
    pub const SQL: &str = r#"DELETE FROM opening WHERE account = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account])
    }
}

/// `forget-play.sql`
#[derive(Clone, Copy, Debug)]
pub struct ForgetPlay<'a> {
    pub account: &'a str,
}
impl ForgetPlay<'_> {
    pub const SQL: &str = r#"DELETE FROM play WHERE account = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account])
    }
}

/// `forget-player.sql`
#[derive(Clone, Copy, Debug)]
pub struct ForgetPlayer<'a> {
    pub account: &'a str,
}
impl ForgetPlayer<'_> {
    pub const SQL: &str = r#"DELETE FROM player WHERE account = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account])
    }
}

/// `forget-track.sql`
#[derive(Clone, Copy, Debug)]
pub struct ForgetTrack<'a> {
    pub account: &'a str,
}
impl ForgetTrack<'_> {
    pub const SQL: &str = r#"DELETE FROM track WHERE account = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.account])
    }
}

/// `get-content-type.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetContentType<'a> {
    pub account: &'a str,
    pub path: &'a str,
}
impl GetContentType<'_> {
    pub const SQL: &str = r#"SELECT content_type FROM file WHERE account = ?1 AND path = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.account, self.path], |row| row.get(0))
            .optional()
    }
}

/// `get-opening.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetOpening;
#[derive(Clone, Debug)]
pub struct GetOpeningRow {
    pub account: String,
    pub profile: String,
    pub message: String,
}
impl GetOpening {
    pub const SQL: &str = r#"SELECT account, profile, message FROM opening WHERE only = 0"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<GetOpeningRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![], |row| {
                Ok(GetOpeningRow {
                    account: row.get(0)?,
                    profile: row.get(1)?,
                    message: row.get(2)?,
                })
            })
            .optional()
    }
}

/// `get-player.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetPlayer<'a> {
    pub account: &'a str,
    pub profile: &'a str,
}
impl GetPlayer<'_> {
    pub const SQL: &str = r#"SELECT state FROM player WHERE account = ?1 AND profile = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.account, self.profile], |row| row.get(0))
            .optional()
    }
}

/// `get-position.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetPosition<'a> {
    pub account: &'a str,
    pub profile: &'a str,
}
#[derive(Clone, Debug)]
pub struct GetPositionRow {
    pub name: String,
    pub cursor: i64,
    pub revision: i64,
    pub seen: String,
}
impl GetPosition<'_> {
    pub const SQL: &str =
        r#"SELECT name, cursor, revision, seen FROM copy WHERE account = ?1 AND profile = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<GetPositionRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.account, self.profile], |row| {
                Ok(GetPositionRow {
                    name: row.get(0)?,
                    cursor: row.get(1)?,
                    revision: row.get(2)?,
                    seen: row.get(3)?,
                })
            })
            .optional()
    }
}

/// `get-ready-copy.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetReadyCopy<'a> {
    pub account: &'a str,
    pub profile: &'a str,
}
#[derive(Clone, Debug)]
pub struct GetReadyCopyRow {
    pub n: i64,
    pub revision: i64,
}
impl GetReadyCopy<'_> {
    pub const SQL: &str =
        r#"SELECT n, revision FROM copy WHERE account = ?1 AND profile = ?2 AND ready"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<GetReadyCopyRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.account, self.profile], |row| {
                Ok(GetReadyCopyRow {
                    n: row.get(0)?,
                    revision: row.get(1)?,
                })
            })
            .optional()
    }
}

/// `get-saved-path.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetSavedPath<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
}
impl GetSavedPath<'_> {
    pub const SQL: &str = r#"SELECT path FROM track
WHERE account = ?1 AND profile = ?2 AND id = ?3 AND queued IS NULL"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.account, self.profile, self.id], |row| {
                row.get(0)
            })
            .optional()
    }
}

/// `get-session.sql`
#[derive(Clone, Copy, Debug)]
pub struct GetSession {
    pub n: i64,
}
#[derive(Clone, Debug)]
pub struct GetSessionRow {
    pub session: Option<String>,
    pub profile_id: Option<String>,
}
impl GetSession {
    pub const SQL: &str = r#"SELECT session, profile_id FROM copy WHERE n = ?1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<GetSessionRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.n], |row| {
                Ok(GetSessionRow {
                    session: row.get(0)?,
                    profile_id: row.get(1)?,
                })
            })
            .optional()
    }
}

/// `has-track.sql`
#[derive(Clone, Copy, Debug)]
pub struct HasTrack<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
    pub path: &'a str,
}
impl HasTrack<'_> {
    pub const SQL: &str = r#"SELECT EXISTS (
  SELECT 1 FROM track
  WHERE account = ?1 AND profile = ?2 AND id = ?3 AND path = ?4
) AS known"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<bool> {
        connection.prepare_cached(Self::SQL)?.query_row(
            params![self.account, self.profile, self.id, self.path],
            |row| row.get(0),
        )
    }
}

/// `insert-track-image.sql`
#[derive(Clone, Copy, Debug)]
pub struct InsertTrackImage<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub track: &'a str,
    pub path: &'a str,
}
impl InsertTrackImage<'_> {
    pub const SQL: &str = r#"INSERT OR IGNORE INTO track_image (account, profile, track, path)
VALUES (?1, ?2, ?3, ?4)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.profile,
            self.track,
            self.path
        ])
    }
}

/// `list-files.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListFiles;
#[derive(Clone, Debug)]
pub struct ListFilesRow {
    pub account: String,
    pub path: String,
}
impl ListFiles {
    pub const SQL: &str = r#"SELECT account, path FROM file"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListFilesRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![], |row| {
                Ok(ListFilesRow {
                    account: row.get(0)?,
                    path: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `list-profiles.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListProfiles;
#[derive(Clone, Debug)]
pub struct ListProfilesRow {
    pub account: String,
    pub profile: String,
}
impl ListProfiles {
    pub const SQL: &str = r#"SELECT DISTINCT account, profile FROM track"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListProfilesRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![], |row| {
                Ok(ListProfilesRow {
                    account: row.get(0)?,
                    profile: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `list-track-images.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListTrackImages<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub track: &'a str,
}
impl ListTrackImages<'_> {
    pub const SQL: &str = r#"SELECT path FROM track_image WHERE account = ?1 AND profile = ?2 AND track = ?3
ORDER BY path"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.account, self.profile, self.track], |row| {
                row.get(0)
            })?
            .collect()
    }
}

/// `list-tracks.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListTracks<'a> {
    pub account: &'a str,
    pub profile: &'a str,
}
#[derive(Clone, Debug)]
pub struct ListTracksRow {
    pub id: String,
    pub path: String,
    pub bytes: i64,
    pub queued: Option<i64>,
}
impl ListTracks<'_> {
    pub const SQL: &str = r#"SELECT id, path, bytes, queued FROM track WHERE account = ?1 AND profile = ?2
ORDER BY queued, id"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListTracksRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.account, self.profile], |row| {
                Ok(ListTracksRow {
                    id: row.get(0)?,
                    path: row.get(1)?,
                    bytes: row.get(2)?,
                    queued: row.get(3)?,
                })
            })?
            .collect()
    }
}

/// `list-unneeded-files.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListUnneededFiles;
#[derive(Clone, Debug)]
pub struct ListUnneededFilesRow {
    pub account: String,
    pub path: String,
}
impl ListUnneededFiles {
    pub const SQL: &str = r#"SELECT account, path FROM file
EXCEPT SELECT account, path FROM track
EXCEPT SELECT account, path FROM track_image"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListUnneededFilesRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![], |row| {
                Ok(ListUnneededFilesRow {
                    account: row.get(0)?,
                    path: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `list-waiting-plays.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListWaitingPlays<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub limit: i64,
}
impl ListWaitingPlays<'_> {
    pub const SQL: &str = r#"SELECT play FROM play WHERE account = ?1 AND profile = ?2 AND NOT open
ORDER BY id LIMIT ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<String>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![self.account, self.profile, self.limit], |row| {
                row.get(0)
            })?
            .collect()
    }
}

/// `list-waiting-profiles.sql`
#[derive(Clone, Copy, Debug)]
pub struct ListWaitingProfiles;
#[derive(Clone, Debug)]
pub struct ListWaitingProfilesRow {
    pub account: String,
    pub profile: String,
}
impl ListWaitingProfiles {
    pub const SQL: &str = r#"SELECT DISTINCT account, profile FROM track WHERE queued IS NOT NULL"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Vec<ListWaitingProfilesRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_map(params![], |row| {
                Ok(ListWaitingProfilesRow {
                    account: row.get(0)?,
                    profile: row.get(1)?,
                })
            })?
            .collect()
    }
}

/// `mark-saved.sql`
#[derive(Clone, Copy, Debug)]
pub struct MarkSaved<'a> {
    pub account: &'a str,
    pub path: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
}
impl MarkSaved<'_> {
    pub const SQL: &str = r#"UPDATE track SET queued = NULL,
  bytes = (SELECT bytes FROM file WHERE account = ?1 AND path = ?2)
WHERE account = ?1 AND profile = ?3 AND id = ?4 AND path = ?2
  AND EXISTS (SELECT 1 FROM file WHERE account = ?1 AND path = ?2)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.path,
            self.profile,
            self.id
        ])
    }
}

/// `next-queued.sql`
#[derive(Clone, Copy, Debug)]
pub struct NextQueued;
impl NextQueued {
    pub const SQL: &str = r#"SELECT COALESCE(MAX(queued), 0) + 1 AS queued FROM track"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<i64> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![], |row| row.get(0))
    }
}

/// `next-waiting.sql`
#[derive(Clone, Copy, Debug)]
pub struct NextWaiting<'a> {
    pub skipped: &'a str,
}
#[derive(Clone, Debug)]
pub struct NextWaitingRow {
    pub account: String,
    pub profile: String,
    pub id: String,
    pub path: String,
}
impl NextWaiting<'_> {
    pub const SQL: &str = r#"SELECT account, profile, id, path FROM track
WHERE queued IS NOT NULL AND account NOT IN (SELECT value FROM json_each(?1))
ORDER BY queued LIMIT 1"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<Option<NextWaitingRow>> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.skipped], |row| {
                Ok(NextWaitingRow {
                    account: row.get(0)?,
                    profile: row.get(1)?,
                    id: row.get(2)?,
                    path: row.get(3)?,
                })
            })
            .optional()
    }
}

/// `put-copy.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutCopy<'a> {
    pub account: &'a str,
    pub profile: &'a str,
}
impl PutCopy<'_> {
    pub const SQL: &str = r#"INSERT INTO copy (account, profile) VALUES (?1, ?2)
ON CONFLICT DO UPDATE SET account = account RETURNING n"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<i64> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![self.account, self.profile], |row| row.get(0))
    }
}

/// `put-file.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutFile<'a> {
    pub account: &'a str,
    pub path: &'a str,
    pub content_type: &'a str,
    pub bytes: i64,
}
impl PutFile<'_> {
    pub const SQL: &str = r#"INSERT OR REPLACE INTO file (account, path, content_type, bytes)
VALUES (?1, ?2, ?3, ?4)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.path,
            self.content_type,
            self.bytes
        ])
    }
}

/// `put-opening.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutOpening<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub message: &'a str,
}
impl PutOpening<'_> {
    pub const SQL: &str = r#"INSERT OR REPLACE INTO opening (only, account, profile, message)
VALUES (0, ?1, ?2, ?3)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.profile,
            self.message
        ])
    }
}

/// `put-play.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutPlay<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
    pub open: bool,
    pub play: &'a str,
}
impl PutPlay<'_> {
    pub const SQL: &str = r#"INSERT OR REPLACE INTO play (account, profile, id, open, play)
VALUES (?1, ?2, ?3, ?4, ?5)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.profile,
            self.id,
            self.open,
            self.play
        ])
    }
}

/// `put-player.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutPlayer<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub state: &'a str,
}
impl PutPlayer<'_> {
    pub const SQL: &str =
        r#"INSERT OR REPLACE INTO player (account, profile, state) VALUES (?1, ?2, ?3)"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.profile,
            self.state
        ])
    }
}

/// `put-track.sql`
#[derive(Clone, Copy, Debug)]
pub struct PutTrack<'a> {
    pub account: &'a str,
    pub profile: &'a str,
    pub id: &'a str,
    pub path: &'a str,
    pub bytes: i64,
    pub queued: Option<i64>,
}
impl PutTrack<'_> {
    pub const SQL: &str = r#"INSERT INTO track (account, profile, id, path, bytes, queued)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT DO UPDATE SET path = excluded.path, bytes = excluded.bytes, queued = excluded.queued"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.account,
            self.profile,
            self.id,
            self.path,
            self.bytes,
            self.queued
        ])
    }
}

/// `restart-copy.sql`
#[derive(Clone, Copy, Debug)]
pub struct RestartCopy<'a> {
    pub name: &'a str,
    pub n: i64,
}
impl RestartCopy<'_> {
    pub const SQL: &str =
        r#"UPDATE copy SET ready = 0, name = ?1, cursor = 0, revision = 0, seen = '' WHERE n = ?2"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection
            .prepare_cached(Self::SQL)?
            .execute(params![self.name, self.n])
    }
}

/// `save-session.sql`
#[derive(Clone, Copy, Debug)]
pub struct SaveSession<'a> {
    pub session: Option<&'a str>,
    pub profile_id: Option<&'a str>,
    pub n: i64,
}
impl SaveSession<'_> {
    pub const SQL: &str = r#"UPDATE copy SET session = ?1, profile_id = ?2 WHERE n = ?3"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<usize> {
        connection.prepare_cached(Self::SQL)?.execute(params![
            self.session,
            self.profile_id,
            self.n
        ])
    }
}

/// `sum-waiting-bytes.sql`
#[derive(Clone, Copy, Debug)]
pub struct SumWaitingBytes;
impl SumWaitingBytes {
    pub const SQL: &str =
        r#"SELECT COALESCE(SUM(bytes), 0) AS bytes FROM track WHERE queued IS NOT NULL"#;

    pub fn run(&self, connection: &Connection) -> rusqlite::Result<i64> {
        connection
            .prepare_cached(Self::SQL)?
            .query_row(params![], |row| row.get(0))
    }
}

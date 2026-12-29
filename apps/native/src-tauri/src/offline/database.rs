//! SQLite persistence for offline operation: cached per-profile libraries, saved/queued tracks,
//! downloaded media metadata, and playback state.

use std::{
    collections::HashSet,
    path::Path,
    sync::{Mutex, MutexGuard},
};

use rusqlite::{Connection, OptionalExtension, Transaction, params};
use streamist_library::ArtistCounts;

use super::{OfflineTrack, SavedTrack, Snapshot};

/// Initial schema: a `track` row with `queued IS NULL` is saved locally; `file` tracks stored
/// media files shared across all profiles of an account.
const SCHEMA: &str = "
CREATE TABLE library (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  revision INTEGER NOT NULL,
  session TEXT NOT NULL,
  profile_id TEXT,
  PRIMARY KEY (account, profile)
) WITHOUT ROWID;
CREATE TABLE entity (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (account, profile, key)
) WITHOUT ROWID;
CREATE TABLE track (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  id TEXT NOT NULL,
  path TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  queued INTEGER,
  PRIMARY KEY (account, profile, id)
) WITHOUT ROWID;
CREATE INDEX track_queue ON track (queued) WHERE queued IS NOT NULL;
CREATE TABLE track_image (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  track TEXT NOT NULL,
  path TEXT NOT NULL,
  PRIMARY KEY (account, profile, track, path),
  FOREIGN KEY (account, profile, track)
    REFERENCES track (account, profile, id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE TABLE file (
  account TEXT NOT NULL,
  path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (account, path)
) WITHOUT ROWID;
";

/// Playback persistence schema: each profile's last queue (for offline fallback) and unsent play
/// history entries (`open = 1` indicates an in-progress play).
const PLAYER_SCHEMA: &str = "
CREATE TABLE player (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (account, profile)
) WITHOUT ROWID;
CREATE TABLE play (
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  id TEXT NOT NULL,
  open INTEGER NOT NULL,
  play TEXT NOT NULL,
  PRIMARY KEY (account, profile, id)
) WITHOUT ROWID;
";

/// Stores the most recent player `OpenMessage` so headless playback can resume without a page.
const OPENING_SCHEMA: &str = "
CREATE TABLE opening (
  only INTEGER PRIMARY KEY CHECK (only = 0),
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  message TEXT NOT NULL
);
";

/// Copies of libraries, whose entities are in the tables of `streamist_library`. Libraries that were
/// kept in another form before are read again.
const COPY_SCHEMA: &str = "
DROP TABLE entity;
DROP TABLE library;
CREATE TABLE copy (
  n INTEGER PRIMARY KEY,
  account TEXT NOT NULL,
  profile TEXT NOT NULL,
  -- What pages need besides, from the last one that the server rendered.
  session TEXT,
  profile_id TEXT,
  -- Whether all of the library was here once, so that pages can be answered from it.
  ready INTEGER NOT NULL DEFAULT 0,
  -- How far it has got; see `LibraryChangesRequestSchema` in `packages/core`.
  name TEXT NOT NULL DEFAULT '',
  cursor INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 0,
  seen TEXT NOT NULL DEFAULT '',
  UNIQUE (account, profile)
);
";

/// Ordered schema migrations: a database at `user_version = n` applies `MIGRATIONS[n..]`.
const MIGRATIONS: [&str; 5] = [
    SCHEMA,
    PLAYER_SCHEMA,
    OPENING_SCHEMA,
    COPY_SCHEMA,
    streamist_library::SCHEMA,
];

/// Track queued for offline download.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    pub account: String,
    pub profile: String,
    pub id: String,
    pub path: String,
    pub images: Vec<String>,
}

pub struct Database {
    writer: Mutex<Connection>,
    /// Reads libraries while another step of one is written; without it, the writer does.
    reader: Option<Mutex<Connection>>,
    /// Belongs to the connection that `read` returns.
    pub(super) artist_counts: ArtistCounts,
}

type Result<T> = rusqlite::Result<T>;

fn next_queued(transaction: &Transaction<'_>) -> Result<i64> {
    transaction.query_row(
        "SELECT COALESCE(MAX(queued), 0) + 1 FROM track",
        [],
        |row| row.get(0),
    )
}

fn images_of(
    connection: &Connection,
    account: &str,
    profile: &str,
    track: &str,
) -> Result<Vec<String>> {
    connection
        .prepare_cached(
            "SELECT path FROM track_image WHERE account = ?1 AND profile = ?2 AND track = ?3
             ORDER BY path",
        )?
        .query_map([account, profile, track], |row| row.get(0))?
        .collect()
}

fn put_track(
    transaction: &Transaction<'_>,
    account: &str,
    profile: &str,
    track: &OfflineTrack,
    queued: Option<i64>,
) -> Result<()> {
    transaction
        .prepare_cached(
            "INSERT INTO track (account, profile, id, path, bytes, queued)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT DO UPDATE SET path = ?4, bytes = ?5, queued = ?6",
        )?
        .execute(params![
            account,
            profile,
            track.id,
            track.path,
            track.bytes.cast_signed(),
            queued
        ])?;
    put_images(transaction, account, profile, track)
}

fn put_images(
    transaction: &Transaction<'_>,
    account: &str,
    profile: &str,
    track: &OfflineTrack,
) -> Result<()> {
    transaction.execute(
        "DELETE FROM track_image WHERE account = ?1 AND profile = ?2 AND track = ?3",
        [account, profile, &track.id],
    )?;
    let mut insert = transaction.prepare_cached(
        "INSERT OR IGNORE INTO track_image (account, profile, track, path)
         VALUES (?1, ?2, ?3, ?4)",
    )?;
    for image in &track.images {
        insert.execute([account, profile, &track.id, image])?;
    }
    Ok(())
}

fn is_corrupt(error: &rusqlite::Error) -> bool {
    matches!(
        error.sqlite_error_code(),
        Some(rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase)
    )
}

fn quarantine_corrupt(path: &Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs());
    for suffix in ["", "-wal", "-shm"] {
        let source = if suffix.is_empty() {
            path.to_path_buf()
        } else {
            let mut os = path.as_os_str().to_os_string();
            os.push(suffix);
            std::path::PathBuf::from(os)
        };
        if !source.exists() {
            continue;
        }
        let mut target_os = source.as_os_str().to_os_string();
        target_os.push(format!(".corrupt.{stamp}"));
        let target = std::path::PathBuf::from(target_os);
        if std::fs::rename(&source, &target).is_err() {
            let _ = std::fs::remove_file(&source);
        }
    }
}

impl Database {
    pub fn open(path: &Path) -> Result<Self> {
        let mut database = match Connection::open(path).and_then(Self::prepare) {
            Ok(database) => database,
            Err(error) if is_corrupt(&error) => {
                eprintln!(
                    "offline database at {} is corrupt ({error}); recreating",
                    path.display()
                );
                quarantine_corrupt(path);
                Self::prepare(Connection::open(path)?)?
            }
            Err(error) => return Err(error),
        };
        let reader = Connection::open(path)?;
        reader.pragma_update(None, "query_only", true)?;
        database.reader = Some(Mutex::new(reader));
        Ok(database)
    }

    fn prepare(mut connection: Connection) -> Result<Self> {
        let check: String = connection.pragma_query_value(None, "quick_check", |row| row.get(0))?;
        if check != "ok" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
                Some(format!("quick_check returned: {check}")),
            ));
        }
        connection.pragma_update(None, "journal_mode", "WAL")?;
        connection.pragma_update(None, "synchronous", "NORMAL")?;
        connection.pragma_update(None, "foreign_keys", true)?;
        let version: i64 = connection.pragma_query_value(None, "user_version", |row| row.get(0))?;
        for (done, migration) in (0_i64..).zip(MIGRATIONS).skip_while(|(n, _)| *n < version) {
            let transaction = connection.transaction()?;
            transaction.execute_batch(migration)?;
            transaction.pragma_update(None, "user_version", done + 1)?;
            transaction.commit()?;
        }
        Ok(Self {
            writer: Mutex::new(connection),
            reader: None,
            artist_counts: ArtistCounts::default(),
        })
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic rolls its transaction back, so the connection stays usable.
        self.writer
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub(super) fn read(&self) -> MutexGuard<'_, Connection> {
        self.reader
            .as_ref()
            .unwrap_or(&self.writer)
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Returns saved and queued tracks for a profile; `url` resolves each saved media path to a URL.
    pub fn snapshot(
        &self,
        account: &str,
        profile: &str,
        url: impl Fn(&str) -> String,
    ) -> Result<Snapshot> {
        let connection = self.lock();
        let mut statement = connection.prepare_cached(
            "SELECT id, path, bytes, queued FROM track WHERE account = ?1 AND profile = ?2
             ORDER BY queued, id",
        )?;
        let mut rows = statement.query([account, profile])?;
        let mut snapshot = Snapshot::default();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if row.get::<_, Option<i64>>(3)?.is_some() {
                snapshot.waiting.push(id);
            } else {
                let path: String = row.get(1)?;
                let images = images_of(&connection, account, profile, &id)?;
                snapshot.saved.push(SavedTrack {
                    url: url(&path),
                    media_path: path,
                    images,
                    id,
                    bytes: row.get::<_, i64>(2)?.cast_unsigned(),
                });
            }
        }
        Ok(snapshot)
    }

    /// Returns the media path of a saved track, or `None` if not saved.
    pub fn saved_path(&self, account: &str, profile: &str, id: &str) -> Result<Option<String>> {
        self.lock()
            .prepare_cached(
                "SELECT path FROM track
                 WHERE account = ?1 AND profile = ?2 AND id = ?3 AND queued IS NULL",
            )?
            .query_row([account, profile, id], |row| row.get(0))
            .optional()
    }

    /// Total byte size remaining across all queued downloads on this device.
    pub fn waiting_bytes(&self) -> Result<u64> {
        self.lock()
            .query_row(
                "SELECT COALESCE(SUM(bytes), 0) FROM track WHERE queued IS NOT NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(i64::cast_unsigned)
    }

    /// Filters `tracks` to those not already saved or queued with identical audio and image paths.
    pub fn new_tracks(
        &self,
        account: &str,
        profile: &str,
        tracks: Vec<OfflineTrack>,
    ) -> Result<Vec<OfflineTrack>> {
        let connection = self.lock();
        let mut known = connection.prepare_cached(
            "SELECT 1 FROM track WHERE account = ?1 AND profile = ?2 AND id = ?3 AND path = ?4",
        )?;
        let mut seen = HashSet::new();
        let mut new = Vec::new();
        for track in tracks {
            if !seen.insert(track.id.clone()) {
                continue;
            }
            let same_audio = known.exists([account, profile, &track.id, &track.path])?;
            let same_images =
                same_audio && images_of(&connection, account, profile, &track.id)? == track.images;
            if !same_images {
                new.push(track);
            }
        }
        Ok(new)
    }

    pub fn choose(&self, account: &str, profile: &str, tracks: &[OfflineTrack]) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let first = next_queued(&transaction)?;
        for (queued, track) in (first..).zip(tracks) {
            put_track(&transaction, account, profile, track, Some(queued))?;
        }
        transaction.commit()
    }

    pub fn remove(&self, account: &str, profile: &str, ids: &[String]) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        for id in ids {
            transaction
                .prepare_cached(
                    "DELETE FROM track WHERE account = ?1 AND profile = ?2 AND id = ?3",
                )?
                .execute([account, profile, id])?;
        }
        transaction.commit()
    }

    /// Returns the next queued track whose account is not in `skipped`.
    pub fn next_waiting(&self, skipped: &HashSet<String>) -> Result<Option<Waiting>> {
        let connection = self.lock();
        let mut statement = connection.prepare_cached(
            "SELECT account, profile, id, path FROM track WHERE queued IS NOT NULL
             ORDER BY queued",
        )?;
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            let account: String = row.get(0)?;
            if skipped.contains(&account) {
                continue;
            }
            let profile: String = row.get(1)?;
            let id: String = row.get(2)?;
            return Ok(Some(Waiting {
                images: images_of(&connection, &account, &profile, &id)?,
                path: row.get(3)?,
                account,
                profile,
                id,
            }));
        }
        Ok(None)
    }

    /// Marks a queued track as saved; returns `false` if the track was removed or replaced in the meantime.
    pub fn saved(&self, track: &Waiting) -> Result<bool> {
        self.lock()
            .execute(
                "UPDATE track SET queued = NULL,
                   bytes = (SELECT bytes FROM file WHERE account = ?1 AND path = ?4)
                 WHERE account = ?1 AND profile = ?2 AND id = ?3 AND path = ?4
                   AND EXISTS (SELECT 1 FROM file WHERE account = ?1 AND path = ?4)",
                [&track.account, &track.profile, &track.id, &track.path],
            )
            .map(|changed| changed > 0)
    }

    /// Cancels all queued downloads and returns the affected `(account, profile)` pairs.
    pub fn drop_waiting(&self) -> Result<Vec<(String, String)>> {
        let connection = self.lock();
        let profiles = connection
            .prepare("SELECT DISTINCT account, profile FROM track WHERE queued IS NOT NULL")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_>>()?;
        connection.execute("DELETE FROM track WHERE queued IS NOT NULL", [])?;
        Ok(profiles)
    }

    pub fn put_file(
        &self,
        account: &str,
        path: &str,
        content_type: &str,
        bytes: u64,
    ) -> Result<()> {
        self.lock().execute(
            "INSERT OR REPLACE INTO file (account, path, content_type, bytes)
             VALUES (?1, ?2, ?3, ?4)",
            params![account, path, content_type, bytes.cast_signed()],
        )?;
        Ok(())
    }

    /// Returns the stored `Content-Type` for a downloaded media file.
    pub fn file(&self, account: &str, path: &str) -> Result<Option<String>> {
        self.lock()
            .query_row(
                "SELECT content_type FROM file WHERE account = ?1 AND path = ?2",
                [account, path],
                |row| row.get(0),
            )
            .optional()
    }

    /// Returns every `(account, profile)` pair that has saved or queued tracks.
    pub fn profiles(&self) -> Result<Vec<(String, String)>> {
        self.lock()
            .prepare_cached("SELECT DISTINCT account, profile FROM track")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    }

    pub fn files(&self) -> Result<Vec<(String, String)>> {
        self.lock()
            .prepare("SELECT account, path FROM file")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    }

    /// Returns stored files no longer referenced by any track or image row across all profiles.
    pub fn unneeded_files(&self) -> Result<Vec<(String, String)>> {
        self.lock()
            .prepare(
                // Neither table is indexed by path, so each is read once rather than per file.
                "SELECT account, path FROM file
                 EXCEPT SELECT account, path FROM track
                 EXCEPT SELECT account, path FROM track_image",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    }

    pub fn forget_file(&self, account: &str, path: &str) -> Result<()> {
        self.lock().execute(
            "DELETE FROM file WHERE account = ?1 AND path = ?2",
            [account, path],
        )?;
        Ok(())
    }

    /// Drops interrupted waiting tracks and saved tracks whose playback file is gone.
    /// Downloads are only started by explicit user actions, never silently re-queued.
    pub fn drop_unbacked(&self) -> Result<()> {
        self.lock().execute(
            "DELETE FROM track WHERE queued IS NOT NULL OR NOT EXISTS (
               SELECT 1 FROM file WHERE file.account = track.account AND file.path = track.path)",
            [],
        )?;
        Ok(())
    }

    /// Deletes all database records for `account` except `file` rows, leaving them for orphan cleanup.
    pub fn forget_account(&self, account: &str) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        super::library::forget(&transaction, account)?;
        for table in ["track", "player", "play", "opening"] {
            transaction.execute(
                &format!("DELETE FROM {table} WHERE account = ?1"),
                [account],
            )?;
        }
        transaction.commit()
    }
}

#[cfg(test)]
impl Database {
    pub fn in_memory() -> Self {
        Self::prepare(Connection::open_in_memory().unwrap()).unwrap()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(id: &str, file: &str, images: &[&str]) -> OfflineTrack {
        OfflineTrack {
            id: id.into(),
            path: format!("/media/audio/{file}"),
            bytes: 10,
            images: images
                .iter()
                .map(|image| format!("/media/image/{image}"))
                .collect(),
        }
    }

    fn waiting(database: &Database, profile: &str) -> Vec<String> {
        database
            .snapshot("a", profile, str::to_owned)
            .unwrap()
            .waiting
    }

    fn save(database: &Database, account: &str) {
        while let Some(next) = database.next_waiting(&HashSet::new()).unwrap() {
            assert_eq!(next.account, account);
            for path in next.images.iter().chain([&next.path]) {
                database.put_file(account, path, "x/y", 20).unwrap();
            }
            assert!(database.saved(&next).unwrap());
        }
    }

    #[test]
    fn saves_tracks_in_the_order_they_were_chosen() {
        let database = Database::in_memory();
        database
            .choose(
                "a",
                "owner",
                &[track("2", "f2", &[]), track("1", "f1", &[])],
            )
            .unwrap();
        database
            .choose("a", "owner", &[track("0", "f0", &[])])
            .unwrap();
        assert_eq!(waiting(&database, "owner"), ["2", "1", "0"]);
        assert_eq!(database.waiting_bytes().unwrap(), 30);

        let known = database
            .new_tracks(
                "a",
                "owner",
                vec![
                    track("1", "f1", &[]),
                    track("2", "replaced", &[]),
                    track("3", "f3", &[]),
                    track("3", "f3", &[]),
                ],
            )
            .unwrap();
        let ids: Vec<_> = known.iter().map(|track| track.id.as_str()).collect();
        assert_eq!(ids, ["2", "3"]);

        // Skipping an unavailable account allows other accounts' downloads to proceed.
        let skipped = HashSet::from(["a".to_owned()]);
        assert_eq!(database.next_waiting(&skipped).unwrap(), None);

        save(&database, "a");
        let snapshot = database.snapshot("a", "owner", str::to_owned).unwrap();
        assert!(snapshot.waiting.is_empty());
        assert_eq!(snapshot.saved.len(), 3);
        assert_eq!(snapshot.saved[0].bytes, 20);
    }

    #[test]
    fn does_not_save_a_track_removed_while_its_file_was_fetched() {
        let database = Database::in_memory();
        database
            .choose("a", "owner", &[track("1", "f1", &[])])
            .unwrap();
        let next = database.next_waiting(&HashSet::new()).unwrap().unwrap();
        database.put_file("a", &next.path, "x/y", 20).unwrap();
        database.remove("a", "owner", &["1".into()]).unwrap();
        assert!(!database.saved(&next).unwrap());
        assert_eq!(
            database.unneeded_files().unwrap(),
            [("a".into(), "/media/audio/f1".into())]
        );
    }

    #[test]
    fn keeps_files_that_another_profile_or_track_needs() {
        let database = Database::in_memory();
        database
            .choose(
                "a",
                "owner",
                &[track("1", "f1", &["cover"]), track("2", "f2", &["cover"])],
            )
            .unwrap();
        database
            .choose("a", "kids", &[track("1", "f1", &["cover"])])
            .unwrap();
        save(&database, "a");
        database
            .remove("a", "owner", &["1".into(), "2".into()])
            .unwrap();
        assert_eq!(
            database.unneeded_files().unwrap(),
            [("a".into(), "/media/audio/f2".into())]
        );
        database.forget_account("a").unwrap();
        assert_eq!(database.unneeded_files().unwrap().len(), 3);
    }

    #[test]
    fn redownloads_when_audio_or_artwork_changes() {
        let database = Database::in_memory();
        database
            .choose(
                "a",
                "owner",
                &[
                    track("same", "f0", &["old"]),
                    track("replaced", "f1", &["old"]),
                    track("covered", "f2", &["old"]),
                ],
            )
            .unwrap();
        save(&database, "a");
        let chosen = database
            .new_tracks(
                "a",
                "owner",
                vec![
                    track("same", "f0", &["old"]),
                    track("replaced", "f9", &["old"]),
                    track("covered", "f2", &["new"]),
                ],
            )
            .unwrap();
        let ids: Vec<_> = chosen.iter().map(|track| track.id.as_str()).collect();
        assert_eq!(ids, ["replaced", "covered"]);
    }

    #[test]
    fn drops_unbacked_and_abandoned_tracks_without_requeuing() {
        let database = Database::in_memory();
        database
            .choose("a", "owner", &[track("1", "f1", &[])])
            .unwrap();
        save(&database, "a");
        database
            .choose("a", "owner", &[track("2", "f2", &[])])
            .unwrap();
        database.forget_file("a", "/media/audio/f1").unwrap();
        database.drop_unbacked().unwrap();
        let snapshot = database.snapshot("a", "owner", str::to_owned).unwrap();
        assert!(snapshot.saved.is_empty());
        assert!(snapshot.waiting.is_empty());
    }

    #[test]
    fn recreates_a_corrupt_database_file() {
        let folder =
            std::env::temp_dir().join(format!("streamist-corrupt-db-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("offline.db");
        std::fs::write(&path, b"not a valid sqlite database file at all").unwrap();

        let database = Database::open(&path).unwrap();
        database
            .choose("a", "owner", &[track("1", "f1", &[])])
            .unwrap();
        assert_eq!(waiting(&database, "owner"), ["1"]);

        let quarantined = std::fs::read_dir(&folder)
            .unwrap()
            .filter_map(std::result::Result::ok)
            .any(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("offline.db.corrupt.")
            });
        assert!(quarantined);
        let _ = std::fs::remove_dir_all(&folder);
    }
}

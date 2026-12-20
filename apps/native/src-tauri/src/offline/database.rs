//! What the host keeps for use without a connection: each profile's library as the server last
//! described it, the tracks chosen to be saved, and the media files stored for them.

use std::{
    collections::HashSet,
    path::Path,
    sync::{Mutex, MutexGuard},
};

use rusqlite::{Connection, OptionalExtension, Transaction, params};

use super::{OfflineTrack, SavedTrack, Snapshot};

/// A track row without `queued` is saved: its playback file is stored. `file` names the stored
/// files, which every profile of the account shares.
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

/// A track whose files are to be fetched.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    pub account: String,
    pub profile: String,
    pub id: String,
    pub path: String,
    pub images: Vec<String>,
}

pub struct Database(Mutex<Connection>);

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
        match Connection::open(path).and_then(Self::prepare) {
            Ok(database) => Ok(database),
            Err(error) if is_corrupt(&error) => {
                eprintln!(
                    "offline database at {} is corrupt ({error}); recreating",
                    path.display()
                );
                quarantine_corrupt(path);
                Self::prepare(Connection::open(path)?)
            }
            Err(error) => Err(error),
        }
    }

    fn prepare(mut connection: Connection) -> Result<Self> {
        let check: String =
            connection.pragma_query_value(None, "quick_check", |row| row.get(0))?;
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
        if version == 0 {
            let transaction = connection.transaction()?;
            transaction.execute_batch(SCHEMA)?;
            transaction.pragma_update(None, "user_version", 1)?;
            transaction.commit()?;
        }
        Ok(Self(Mutex::new(connection)))
    }

    pub(super) fn lock(&self) -> MutexGuard<'_, Connection> {
        // A panic rolls its transaction back, so the connection stays usable.
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The tracks of a profile; `url` is left for the caller, who knows where files are.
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
                snapshot.saved.push(SavedTrack {
                    id,
                    url: url(&row.get::<_, String>(1)?),
                    bytes: row.get::<_, i64>(2)?.cast_unsigned(),
                });
            }
        }
        Ok(snapshot)
    }

    /// The bytes still to be fetched for all waiting tracks of the device.
    pub fn waiting_bytes(&self) -> Result<u64> {
        self.lock()
            .query_row(
                "SELECT COALESCE(SUM(bytes), 0) FROM track WHERE queued IS NOT NULL",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map(i64::cast_unsigned)
    }

    /// The tracks among `tracks` that are neither saved nor waiting with the same file.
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
            if seen.insert(track.id.clone())
                && !known.exists([account, profile, &track.id, &track.path])?
            {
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

    /// Follows the library: removes the tracks it no longer has, queues those whose playback file
    /// was replaced, and takes over their artwork. It tells whether anything changed.
    pub fn follow(
        &self,
        account: &str,
        profile: &str,
        gone: &[String],
        current: &[OfflineTrack],
    ) -> Result<bool> {
        self.remove(account, profile, gone)?;
        let mut changed = !gone.is_empty();
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let mut next = next_queued(&transaction)?;
        for track in current {
            let path: Option<String> = transaction
                .prepare_cached(
                    "SELECT path FROM track WHERE account = ?1 AND profile = ?2 AND id = ?3",
                )?
                .query_row([account, profile, &track.id], |row| row.get(0))
                .optional()?;
            let Some(path) = path else {
                continue;
            };
            if path != track.path {
                put_track(&transaction, account, profile, track, Some(next))?;
                next += 1;
                changed = true;
            } else if images_of(&transaction, account, profile, &track.id)? != track.images {
                put_images(&transaction, account, profile, track)?;
                changed = true;
            }
        }
        transaction.commit()?;
        Ok(changed)
    }

    /// The next track to fetch, of an account that is not in `skipped`.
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

    /// Marks a track saved. It is false when the track was removed or replaced meanwhile.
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

    /// Gives up every waiting track and returns the profiles that had some.
    pub fn drop_waiting(&self) -> Result<Vec<(String, String)>> {
        let connection = self.lock();
        let profiles = connection
            .prepare("SELECT DISTINCT account, profile FROM track WHERE queued IS NOT NULL")?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_>>()?;
        connection.execute("DELETE FROM track WHERE queued IS NOT NULL", [])?;
        Ok(profiles)
    }

    /// Artwork of chosen tracks that is not stored, with a profile that shows it.
    pub fn missing_images(&self) -> Result<Vec<(String, String, String)>> {
        self.lock()
            .prepare(
                "SELECT account, MIN(profile), path FROM track_image
                 WHERE NOT EXISTS (
                   SELECT 1 FROM file
                   WHERE file.account = track_image.account AND file.path = track_image.path)
                 GROUP BY account, path",
            )?
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect()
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

    /// The content type of a stored file.
    pub fn file(&self, account: &str, path: &str) -> Result<Option<String>> {
        self.lock()
            .query_row(
                "SELECT content_type FROM file WHERE account = ?1 AND path = ?2",
                [account, path],
                |row| row.get(0),
            )
            .optional()
    }

    /// Every profile with tracks to save.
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

    /// Stored files that no track of any profile needs.
    pub fn unneeded_files(&self) -> Result<Vec<(String, String)>> {
        self.lock()
            .prepare(
                "SELECT account, path FROM file
                 WHERE NOT EXISTS (
                   SELECT 1 FROM track
                   WHERE track.account = file.account AND track.path = file.path)
                 AND NOT EXISTS (
                   SELECT 1 FROM track_image
                   WHERE track_image.account = file.account AND track_image.path = file.path)",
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

    /// Queues saved tracks whose playback file is gone.
    pub fn queue_lost(&self) -> Result<()> {
        self.lock().execute(
            "UPDATE track SET queued = 0 WHERE queued IS NULL AND NOT EXISTS (
               SELECT 1 FROM file WHERE file.account = track.account AND file.path = track.path)",
            [],
        )?;
        Ok(())
    }

    /// Forgets everything of an account but its files, which then are unneeded.
    pub fn forget_account(&self, account: &str) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        for table in ["library", "entity", "track"] {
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

        // An account whose server is away does not hold up another one.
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
    fn follows_the_library() {
        let database = Database::in_memory();
        database
            .choose(
                "a",
                "owner",
                &[
                    track("gone", "f0", &[]),
                    track("replaced", "f1", &["old"]),
                    track("covered", "f2", &["old"]),
                ],
            )
            .unwrap();
        save(&database, "a");
        let current = [
            track("replaced", "f9", &["old"]),
            track("covered", "f2", &["new"]),
            track("never chosen", "f3", &[]),
        ];
        let follow = |gone: &[String]| database.follow("a", "owner", gone, &current).unwrap();
        assert!(follow(&["gone".into()]));
        assert!(!follow(&[]));
        let snapshot = database.snapshot("a", "owner", str::to_owned).unwrap();
        assert_eq!(snapshot.waiting, ["replaced"]);
        assert_eq!(snapshot.saved.len(), 1);
        assert_eq!(snapshot.saved[0].id, "covered");
        assert_eq!(
            database.missing_images().unwrap(),
            [("a".into(), "owner".into(), "/media/image/new".into())]
        );
    }

    #[test]
    fn queues_a_saved_track_again_when_its_file_is_lost() {
        let database = Database::in_memory();
        database
            .choose("a", "owner", &[track("1", "f1", &[])])
            .unwrap();
        save(&database, "a");
        database.forget_file("a", "/media/audio/f1").unwrap();
        database.queue_lost().unwrap();
        assert_eq!(waiting(&database, "owner"), ["1"]);
        assert_eq!(
            database.drop_waiting().unwrap(),
            [("a".into(), "owner".into())]
        );
        assert_eq!(waiting(&database, "owner"), Vec::<String>::new());
    }

    #[test]
    fn recreates_a_corrupt_database_file() {
        let folder = std::env::temp_dir().join(format!(
            "streamist-corrupt-db-test-{}",
            std::process::id()
        ));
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

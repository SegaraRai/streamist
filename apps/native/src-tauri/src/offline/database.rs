//! SQLite persistence for offline operation: cached per-profile libraries, saved/queued tracks,
//! downloaded media metadata, and playback state.

use std::{
    collections::HashSet,
    path::Path,
    sync::{Mutex, MutexGuard},
};

use rusqlite::{Connection, Transaction};
use serde_json::json;
use streamist_library::ArtistCounts;

use super::{OfflineTrack, SavedTrack, Snapshot, queries::*};

/// Ordered schema migrations: a database at `user_version = n` applies `MIGRATIONS[n..]`. The tool
/// that checks `queries/`, `tools/rusqlite`, has the same list.
const MIGRATIONS: [&str; 5] = [
    include_str!("migrations/0001_tracks.sql"),
    include_str!("migrations/0002_player.sql"),
    include_str!("migrations/0003_opening.sql"),
    include_str!("migrations/0004_copies.sql"),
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
    /// Dedicated read-only connection for concurrent library queries during sync writes; falls back to the write connection if absent.
    reader: Option<Mutex<Connection>>,
    /// Cached artist counts scoped to the connection returned by `read()`.
    pub(super) artist_counts: ArtistCounts,
}

type Result<T> = rusqlite::Result<T>;

fn images_of(
    connection: &Connection,
    account: &str,
    profile: &str,
    track: &str,
) -> Result<Vec<String>> {
    ListTrackImages {
        account,
        profile,
        track,
    }
    .run(connection)
}

fn put_track(
    transaction: &Transaction<'_>,
    account: &str,
    profile: &str,
    track: &OfflineTrack,
    queued: Option<i64>,
) -> Result<()> {
    PutTrack {
        account,
        profile,
        id: &track.id,
        path: &track.path,
        bytes: track.bytes.cast_signed(),
        queued,
    }
    .run(transaction)?;
    put_images(transaction, account, profile, track)
}

fn put_images(
    transaction: &Transaction<'_>,
    account: &str,
    profile: &str,
    track: &OfflineTrack,
) -> Result<()> {
    DeleteTrackImages {
        account,
        profile,
        track: &track.id,
    }
    .run(transaction)?;
    for path in &track.images {
        InsertTrackImage {
            account,
            profile,
            track: &track.id,
            path,
        }
        .run(transaction)?;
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
                log::error!(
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
        let mut snapshot = Snapshot::default();
        for track in (ListTracks { account, profile }).run(&connection)? {
            if track.queued.is_some() {
                snapshot.waiting.push(track.id);
            } else {
                snapshot.saved.push(SavedTrack {
                    url: url(&track.path),
                    images: images_of(&connection, account, profile, &track.id)?,
                    media_path: track.path,
                    id: track.id,
                    bytes: track.bytes.cast_unsigned(),
                });
            }
        }
        Ok(snapshot)
    }

    /// Returns the media path of a saved track, or `None` if not saved.
    pub fn saved_path(&self, account: &str, profile: &str, id: &str) -> Result<Option<String>> {
        GetSavedPath {
            account,
            profile,
            id,
        }
        .run(&self.lock())
    }

    /// Total byte size remaining across all queued downloads on this device.
    pub fn waiting_bytes(&self) -> Result<u64> {
        SumWaitingBytes.run(&self.lock()).map(i64::cast_unsigned)
    }

    /// Filters `tracks` to those not already saved or queued with identical audio and image paths.
    pub fn new_tracks(
        &self,
        account: &str,
        profile: &str,
        tracks: Vec<OfflineTrack>,
    ) -> Result<Vec<OfflineTrack>> {
        let connection = self.lock();
        let mut seen = HashSet::new();
        let mut new = Vec::new();
        for track in tracks {
            if !seen.insert(track.id.clone()) {
                continue;
            }
            let same_audio = HasTrack {
                account,
                profile,
                id: &track.id,
                path: &track.path,
            }
            .run(&connection)?;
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
        let first = NextQueued.run(&transaction)?;
        for (queued, track) in (first..).zip(tracks) {
            put_track(&transaction, account, profile, track, Some(queued))?;
        }
        transaction.commit()
    }

    pub fn remove(&self, account: &str, profile: &str, ids: &[String]) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        for id in ids {
            DeleteTrack {
                account,
                profile,
                id,
            }
            .run(&transaction)?;
        }
        transaction.commit()
    }

    /// Returns the next queued track whose account is not in `skipped`.
    pub fn next_waiting(&self, skipped: &HashSet<String>) -> Result<Option<Waiting>> {
        let connection = self.lock();
        let skipped = json!(skipped).to_string();
        let Some(track) = (NextWaiting { skipped: &skipped }).run(&connection)? else {
            return Ok(None);
        };
        Ok(Some(Waiting {
            images: images_of(&connection, &track.account, &track.profile, &track.id)?,
            path: track.path,
            account: track.account,
            profile: track.profile,
            id: track.id,
        }))
    }

    /// Marks a queued track as saved; returns `false` if the track was removed or replaced in the meantime.
    pub fn saved(&self, track: &Waiting) -> Result<bool> {
        MarkSaved {
            account: &track.account,
            profile: &track.profile,
            id: &track.id,
            path: &track.path,
        }
        .run(&self.lock())
        .map(|changed| changed > 0)
    }

    /// Cancels all queued downloads and returns the affected `(account, profile)` pairs.
    pub fn drop_waiting(&self) -> Result<Vec<(String, String)>> {
        let connection = self.lock();
        let profiles = ListWaitingProfiles.run(&connection)?;
        DeleteWaiting.run(&connection)?;
        Ok(profiles
            .into_iter()
            .map(|row| (row.account, row.profile))
            .collect())
    }

    pub fn put_file(
        &self,
        account: &str,
        path: &str,
        content_type: &str,
        bytes: u64,
    ) -> Result<()> {
        PutFile {
            account,
            path,
            content_type,
            bytes: bytes.cast_signed(),
        }
        .run(&self.lock())?;
        Ok(())
    }

    /// Returns the stored `Content-Type` for a downloaded media file.
    pub fn file(&self, account: &str, path: &str) -> Result<Option<String>> {
        GetContentType { account, path }.run(&self.lock())
    }

    /// Returns every `(account, profile)` pair that has saved or queued tracks.
    pub fn profiles(&self) -> Result<Vec<(String, String)>> {
        let rows = ListProfiles.run(&self.lock())?;
        Ok(rows
            .into_iter()
            .map(|row| (row.account, row.profile))
            .collect())
    }

    pub fn files(&self) -> Result<Vec<(String, String)>> {
        let rows = ListFiles.run(&self.lock())?;
        Ok(rows
            .into_iter()
            .map(|row| (row.account, row.path))
            .collect())
    }

    /// Returns stored files no longer referenced by any track or image row across all profiles.
    pub fn unneeded_files(&self) -> Result<Vec<(String, String)>> {
        let rows = ListUnneededFiles.run(&self.lock())?;
        Ok(rows
            .into_iter()
            .map(|row| (row.account, row.path))
            .collect())
    }

    pub fn forget_file(&self, account: &str, path: &str) -> Result<()> {
        DeleteFile { account, path }.run(&self.lock())?;
        Ok(())
    }

    /// Drops interrupted waiting tracks and saved tracks whose playback file is gone.
    /// Downloads are only started by explicit user actions, never silently re-queued.
    pub fn drop_unbacked(&self) -> Result<()> {
        DeleteUnbacked.run(&self.lock())?;
        Ok(())
    }

    /// Deletes all database records for `account` except `file` rows, leaving them for orphan cleanup.
    pub fn forget_account(&self, account: &str) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        super::library::forget(&transaction, account)?;
        ForgetTrack { account }.run(&transaction)?;
        ForgetPlayer { account }.run(&transaction)?;
        ForgetPlay { account }.run(&transaction)?;
        ForgetOpening { account }.run(&transaction)?;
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

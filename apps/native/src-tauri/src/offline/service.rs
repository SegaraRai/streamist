use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};

use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;
use url::Url;

use crate::auth::accounts::Accounts;

use super::{
    Notice, OfflineError, OfflineTrack, RESERVED_BYTES, Snapshot,
    database::Database,
    downloads::{Download, Source},
    folder::{self, Folder, Progress},
    model::Event,
};

pub fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Maps a valid media path (`/media/audio/{id}` or `/media/image/{id}`) to its local filename.
pub fn file_name(path: &str) -> Option<String> {
    let (id, extension) = if let Some(id) = path.strip_prefix("/media/audio/") {
        (id, "media")
    } else {
        (path.strip_prefix("/media/image/")?, "image")
    };
    safe_id(id).then(|| format!("{id}.{extension}"))
}

type Tell = Box<dyn Fn(&str, &str, Notice) + Send + Sync>;

pub struct Inner<S> {
    pub database: Database,
    pub(super) folder: Folder,
    /// Last observed availability of the offline storage folder.
    pub(super) reachable: AtomicBool,
    /// Serializes operations that write offline files (downloads and folder relocations).
    pub(super) writing: tokio::sync::Mutex<()>,
    pub(super) source: S,
    pub(super) tell: Tell,
    pub(super) wake: Notify,
    pub(super) current: Mutex<Option<Download>>,
    /// Serializes file deletions against download existence checks.
    pub(super) files: Mutex<()>,
}

/// Manages offline media files and cached libraries across all accounts on this device.
pub struct Offline<S = Accounts>(Arc<Inner<S>>);

impl<S> Clone for Offline<S> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<S> std::ops::Deref for Offline<S> {
    type Target = Inner<S>;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl<S: Source> Offline<S> {
    pub fn open(
        data: &Path,
        source: S,
        tell: impl Fn(&str, &str, Notice) + Send + Sync + 'static,
    ) -> Result<Self, OfflineError> {
        std::fs::create_dir_all(data)?;
        let offline = Self(Arc::new(Inner {
            database: Database::open(&data.join("offline.db"))?,
            folder: Folder::open(data)?,
            reachable: AtomicBool::new(false),
            writing: tokio::sync::Mutex::default(),
            source,
            tell: Box::new(tell),
            wake: Notify::new(),
            current: Mutex::default(),
            files: Mutex::default(),
        }));
        offline.folder.clear_left();
        offline.reach()?;
        Ok(offline)
    }

    /// Checks whether the storage folder is accessible. When availability transitions to `true`,
    /// reconciles disk state with SQLite and notifies pages; while unavailable, preserves DB records.
    pub(super) fn reach(&self) -> Result<bool, OfflineError> {
        let available = self.folder.is_available();
        if self.reachable.swap(available, Ordering::SeqCst) != available {
            if available {
                self.reconcile()?;
            }
            self.tell_all()?;
        }
        Ok(available)
    }

    pub(super) fn tell_all(&self) -> Result<(), OfflineError> {
        for (account, profile) in self.database.profiles()? {
            (self.tell)(&account, &profile, Notice::Changed);
        }
        Ok(())
    }

    /// Relocates offline files into a subdirectory of `parent` (or back to the default app data
    /// directory if `None`), keeping the old location active until all files are copied.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub async fn move_to(&self, parent: Option<PathBuf>) -> Result<(), OfflineError> {
        {
            let mut moving = self.folder.moving.lock().expect("no move panics");
            if moving.is_some() {
                return Err(OfflineError::failed("The files are already being moved"));
            }
            *moving = Some(Progress::default());
        }
        self.stop(|_| true);
        let _writing = self.writing.lock().await;
        let offline = self.clone();
        let result =
            tauri::async_runtime::spawn_blocking(move || offline.relocate(parent.as_deref()))
                .await
                .map_err(OfflineError::failed)
                .flatten();
        *self.folder.moving.lock().expect("no move panics") = None;
        result
    }

    pub(super) fn relocate(&self, parent: Option<&Path>) -> Result<(), OfflineError> {
        let target = self.folder.prepare(parent)?;
        if target == self.folder.path() {
            return Ok(());
        }
        // If the previous folder is unavailable, skip copying and reconcile after switching.
        if self.folder.is_available() {
            let files: Vec<_> = self
                .database
                .files()?
                .iter()
                .filter_map(|(account, path)| Some(Path::new(account).join(file_name(path)?)))
                .collect();
            if let Err(error) = self.folder.copy(&files, &target) {
                self.folder.clear(&target);
                return Err(error);
            }
        }
        {
            let _files = self.files.lock().expect("no removal panics");
            self.folder.switch(&target)?;
        }
        self.reachable.store(true, Ordering::SeqCst);
        self.reconcile()?;
        self.tell_all()?;
        self.folder.clear_left();
        Ok(())
    }

    /// Reconciles the SQLite database with files on disk after an unclean shutdown.
    pub(super) fn reconcile(&self) -> Result<(), OfflineError> {
        let mut known = HashSet::new();
        for (account, path) in self.database.files()? {
            match self.path(&account, &path) {
                Some(file) if file.is_file() => {
                    known.insert(file);
                }
                _ => {
                    self.database.forget_file(&account, &path)?;
                }
            }
        }
        self.database.drop_unbacked()?;
        for account in std::fs::read_dir(self.folder.path())? {
            for entry in std::fs::read_dir(account?.path()).into_iter().flatten() {
                let entry = entry?.path();
                // In a user-selected folder, only delete files with app-managed extensions.
                let own = !self.folder.is_chosen() || entry.is_file() && folder::is_media(&entry);
                if known.contains(&entry) || !own {
                    continue;
                }
                if !entry.is_file() {
                    continue;
                }
                // Unfinished downloads left by an interrupted run.
                if let Err(error) = std::fs::remove_file(&entry) {
                    log::warn!("could not remove {}: {error}", entry.display());
                }
            }
        }
        self.remove_unneeded()
    }

    /// Returns the local filesystem path for an account's media path.
    pub(super) fn path(&self, account: &str, path: &str) -> Option<PathBuf> {
        Some(self.folder.path().join(account).join(file_name(path)?))
    }

    /// Returns the local file path and `Content-Type` if stored and accessible.
    pub fn file(&self, account: &str, path: &str) -> Option<(PathBuf, String)> {
        if !self.reachable.load(Ordering::SeqCst) {
            return None;
        }
        let content_type = self.database.file(account, path).ok()??;
        Some((self.path(account, path)?, content_type))
    }

    /// Returns the track's media path if saved for `profile` and the storage folder is accessible.
    pub fn saved(&self, account: &str, profile: &str, id: &str) -> Option<String> {
        if !self.reachable.load(Ordering::SeqCst) {
            return None;
        }
        self.database.saved_path(account, profile, id).ok()?
    }

    /// Returns the profile's saved and queued tracks, or an empty snapshot while storage is unavailable.
    pub fn snapshot(&self, account: &str, profile: &str) -> Result<Snapshot, OfflineError> {
        if !self.reachable.load(Ordering::SeqCst) {
            return Ok(Snapshot::default());
        }
        Ok(self.database.snapshot(account, profile, |path| {
            self.path(account, path)
                .and_then(|file| Url::from_file_path(file).ok())
                .map(String::from)
                .unwrap_or_default()
        })?)
    }

    pub fn save(
        &self,
        account: &str,
        profile: &str,
        tracks: Vec<OfflineTrack>,
        free: u64,
    ) -> Result<(), OfflineError> {
        check(&tracks)?;
        let tracks = self.database.new_tracks(account, profile, tracks)?;
        if tracks.is_empty() {
            return Ok(());
        }
        let mut needed = 0_u64;
        for track in &tracks {
            if self.database.file(account, &track.path)?.is_none() {
                needed = needed.saturating_add(track.bytes);
            }
        }
        let free = free
            .saturating_sub(RESERVED_BYTES)
            .saturating_sub(self.database.waiting_bytes()?);
        if needed > free {
            return Err(OfflineError::Full { needed, free });
        }
        self.database.choose(account, profile, &tracks)?;
        (self.tell)(account, profile, Notice::Changed);
        self.wake.notify_one();
        Ok(())
    }

    pub fn remove(&self, account: &str, profile: &str, ids: &[String]) -> Result<(), OfflineError> {
        self.database.remove(account, profile, ids)?;
        self.stop(|download| {
            download.account == account && download.profile == profile && ids.contains(&download.id)
        });
        (self.tell)(account, profile, Notice::Changed);
        self.remove_unneeded()
    }

    /// Deletes all offline records and files for a signed-out `account`.
    pub fn forget(&self, account: &str) -> Result<(), OfflineError> {
        self.database.forget_account(account)?;
        self.stop(|download| download.account == account);
        self.remove_unneeded()
    }

    pub(super) fn remove_unneeded(&self) -> Result<(), OfflineError> {
        if !self.folder.is_available() {
            return Ok(());
        }
        let _files = self.files.lock().expect("no removal panics");
        for (account, path) in self.database.unneeded_files()? {
            let Some(file) = self.path(&account, &path) else {
                continue;
            };
            match std::fs::remove_file(&file) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                    // File may be open for playback; leave its DB record so a later cleanup retries deletion.
                    log::warn!("could not remove {}: {error}", file.display());
                }
                _ => self.database.forget_file(&account, &path)?,
            }
        }
        Ok(())
    }
}

fn check(tracks: &[OfflineTrack]) -> Result<(), OfflineError> {
    let stored_as =
        |path: &str, extension: &str| file_name(path).is_some_and(|name| name.ends_with(extension));
    let valid = tracks.iter().all(|track| {
        safe_id(&track.id)
            && stored_as(&track.path, ".media")
            && track.images.iter().all(|image| stored_as(image, ".image"))
    });
    if valid {
        Ok(())
    } else {
        Err(OfflineError::failed("Invalid offline track"))
    }
}

/// Tauri app handle used to emit offline change events once a window exists.
static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn tell_pages_of(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// Opens the offline store and spawns its background download worker.
pub fn start(data: &Path, accounts: Accounts) -> Result<Offline, OfflineError> {
    let offline = Offline::open(data, accounts, move |account, profile, notice| {
        let (event, reason) = match notice {
            Notice::Changed => ("offline://changed", None),
            Notice::Full => ("offline://failed", Some("full")),
            Notice::Missing => ("offline://failed", Some("missing")),
        };
        if let Some(app) = APP.get() {
            let _ = app.emit(
                event,
                Event {
                    account,
                    profile,
                    reason,
                },
            );
        }
    })?;
    tauri::async_runtime::spawn(offline.clone().run());
    Ok(offline)
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        sync::atomic::{AtomicBool, Ordering},
        time::Duration,
    };

    use super::{super::downloads::DownloadError, *};

    const FREE: u64 = RESERVED_BYTES + 1_000;

    /// Mock media server supporting simulated offline and hanging-request states.
    #[derive(Default)]
    struct Server {
        files: HashMap<&'static str, &'static str>,
        away: AtomicBool,
        hangs: AtomicBool,
    }

    impl Source for Arc<Server> {
        async fn fetch(
            &self,
            _: &str,
            _: &str,
            path: &str,
        ) -> Result<reqwest::Response, DownloadError> {
            if self.hangs.load(Ordering::SeqCst) {
                std::future::pending::<()>().await;
            }
            if self.away.load(Ordering::SeqCst) {
                return Err(DownloadError::Interrupted);
            }
            let body = self.files.get(path).ok_or(DownloadError::Missing)?;
            Ok(tauri::http::Response::builder()
                .header("content-type", "audio/webm")
                .body(*body)
                .unwrap()
                .into())
        }
    }

    struct Device {
        data: PathBuf,
        server: Arc<Server>,
        offline: Offline<Arc<Server>>,
        notices: Arc<Mutex<Vec<Notice>>>,
    }

    impl Device {
        fn new() -> Self {
            let server = Arc::new(Server {
                files: HashMap::from([
                    ("/media/audio/f1", "one"),
                    ("/media/audio/f2", "second"),
                    ("/media/image/cover", "image"),
                ]),
                ..Server::default()
            });
            let data = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            let notices = Arc::<Mutex<Vec<Notice>>>::default();
            let offline = Self::open(&data, &server, &notices);
            Self {
                data,
                server,
                offline,
                notices,
            }
        }

        fn open(
            data: &Path,
            server: &Arc<Server>,
            notices: &Arc<Mutex<Vec<Notice>>>,
        ) -> Offline<Arc<Server>> {
            let notices = notices.clone();
            Offline::open(data, server.clone(), move |_, _, notice| {
                notices.lock().unwrap().push(notice);
            })
            .unwrap()
        }

        fn files(&self) -> Vec<String> {
            let mut files: Vec<_> = std::fs::read_dir(self.data.join("offline/a"))
                .into_iter()
                .flatten()
                .map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect();
            files.sort();
            files
        }
    }

    impl Drop for Device {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.data);
        }
    }

    fn track(id: &str, file: &str) -> OfflineTrack {
        OfflineTrack {
            id: id.into(),
            path: format!("/media/audio/{file}"),
            bytes: 400,
            images: vec!["/media/image/cover".into()],
        }
    }

    const NOTHING: [&str; 0] = [];

    #[test]
    fn stores_the_files_of_chosen_tracks() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            let offline = &device.offline;
            offline
                .save("a", "owner", vec![track("1", "f1"), track("2", "f2")], FREE)
                .unwrap();
            assert!(!offline.pass().await.unwrap());
            let snapshot = offline.snapshot("a", "owner").unwrap();
            assert!(snapshot.waiting.is_empty());
            assert_eq!(snapshot.saved.len(), 2);
            assert_eq!(snapshot.saved[0].bytes, 3);
            assert_eq!(device.files(), ["cover.image", "f1.media", "f2.media"]);

            let url = &snapshot.saved[0].url;
            let file = Url::parse(url).unwrap().to_file_path().unwrap();
            assert_eq!(std::fs::read_to_string(file).unwrap(), "one");
            let saved = |profile: &str| offline.saved("a", profile, "1");
            assert_eq!(saved("owner").as_deref(), Some("/media/audio/f1"));
            assert_eq!(saved("other"), None);

            offline.remove("a", "owner", &["1".into()]).unwrap();
            assert_eq!(device.files(), ["cover.image", "f2.media"]);
            offline.forget("a").unwrap();
            assert_eq!(device.files(), NOTHING);
        });
    }

    #[test]
    fn refuses_tracks_that_do_not_fit() {
        let device = Device::new();
        let offline = &device.offline;
        offline
            .save("a", "owner", vec![track("1", "f1")], FREE)
            .unwrap();
        // Queued tracks reserve space against the free quota even before downloading.
        let refused = offline.save("a", "owner", vec![track("2", "f2")], FREE - 400);
        assert!(matches!(
            refused,
            Err(OfflineError::Full {
                needed: 400,
                free: 200
            })
        ));
        assert_eq!(offline.snapshot("a", "owner").unwrap().waiting, ["1"]);
    }

    #[test]
    fn cleans_up_abandoned_and_missing_files_on_restart_without_redownloading() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            device.server.away.store(true, Ordering::SeqCst);
            device
                .offline
                .save("a", "owner", vec![track("1", "f1")], FREE)
                .unwrap();
            assert!(device.offline.pass().await.unwrap());
            let snapshot = device.offline.snapshot("a", "owner").unwrap();
            assert_eq!(snapshot.waiting, ["1"]);

            // Partial `.download` files are deleted on restart and queued tracks are not auto-resumed.
            let directory = device.data.join("offline/a");
            std::fs::create_dir_all(&directory).unwrap();
            std::fs::write(directory.join("f1.media.download"), "o").unwrap();
            device.server.away.store(false, Ordering::SeqCst);
            let restarted = Device::open(&device.data, &device.server, &device.notices);
            assert_eq!(device.files(), NOTHING);
            assert!(restarted.snapshot("a", "owner").unwrap().waiting.is_empty());
            assert!(!restarted.pass().await.unwrap());
            assert_eq!(device.files(), NOTHING);

            // An explicit save downloads the track.
            restarted
                .save("a", "owner", vec![track("1", "f1")], FREE)
                .unwrap();
            assert!(!restarted.pass().await.unwrap());
            assert_eq!(device.files(), ["cover.image", "f1.media"]);

            // Missing files are removed from the DB rather than silently re-downloaded.
            std::fs::remove_file(directory.join("f1.media")).unwrap();
            let restarted = Device::open(&device.data, &device.server, &device.notices);
            let snapshot = restarted.snapshot("a", "owner").unwrap();
            assert!(snapshot.saved.is_empty());
            assert!(snapshot.waiting.is_empty());
        });
    }

    #[test]
    fn moves_the_files_to_a_chosen_folder_and_back() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            let offline = &device.offline;
            let tracks = vec![track("1", "f1"), track("2", "f2")];
            offline.save("a", "owner", tracks, FREE).unwrap();
            offline.pass().await.unwrap();

            let music = device.data.join("music");
            std::fs::create_dir_all(music.join("a")).unwrap();
            std::fs::write(music.join("a/own.media"), "the user's").unwrap();
            offline.move_to(Some(music.clone())).await.unwrap();
            let chosen = music.join("Streamist Offline");
            assert_eq!(offline.folder.path(), chosen);
            assert_eq!(device.files(), NOTHING);
            let saved = offline.snapshot("a", "owner").unwrap().saved;
            assert_eq!(saved.len(), 2);
            let file = Url::parse(&saved[0].url).unwrap().to_file_path().unwrap();
            assert!(file.starts_with(&chosen));
            assert_eq!(std::fs::read_to_string(file).unwrap(), "one");

            // Custom folder persists across restarts without deleting user-owned files.
            std::fs::create_dir(chosen.join("a/mine")).unwrap();
            std::fs::write(chosen.join("a/note.txt"), "the user's").unwrap();
            std::fs::write(chosen.join("a/f9.media"), "left over").unwrap();
            let offline = Device::open(&device.data, &device.server, &device.notices);
            assert_eq!(offline.snapshot("a", "owner").unwrap().saved.len(), 2);
            assert!(!chosen.join("a/f9.media").exists());

            offline.move_to(None).await.unwrap();
            assert_eq!(device.files(), ["cover.image", "f1.media", "f2.media"]);
            assert_eq!(offline.snapshot("a", "owner").unwrap().saved.len(), 2);
            assert!(!chosen.join("a/f1.media").exists());
            assert!(chosen.join("a/mine").is_dir());
            assert!(chosen.join("a/note.txt").is_file());
            assert!(music.join("a/own.media").is_file());
        });
    }

    #[test]
    fn refuses_a_folder_that_holds_something_else() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            let offline = &device.offline;
            let music = device.data.join("music");
            let taken = music.join("Streamist Offline");
            std::fs::create_dir_all(&taken).unwrap();
            // A marker owned by another installation must reject folder reuse.
            std::fs::write(taken.join(".streamist"), "elsewhere").unwrap();
            let refused = offline.move_to(Some(music)).await;
            assert!(matches!(refused, Err(OfflineError::InUse)));
            assert!(!offline.folder.is_chosen());
            assert!(offline.folder.moving.lock().unwrap().is_none());
        });
    }

    #[test]
    fn waits_for_a_chosen_folder_whose_drive_is_missing() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            let drive = device.data.join("drive");
            let unplugged = device.data.join("unplugged");
            std::fs::create_dir(&drive).unwrap();
            let offline = &device.offline;
            offline
                .save("a", "owner", vec![track("1", "f1")], FREE)
                .unwrap();
            offline.pass().await.unwrap();
            offline.move_to(Some(drive.clone())).await.unwrap();

            std::fs::rename(&drive, &unplugged).unwrap();
            let offline = Device::open(&device.data, &device.server, &device.notices);
            // While the drive is disconnected, report empty state without deleting DB records.
            assert!(offline.snapshot("a", "owner").unwrap().saved.is_empty());
            assert!(offline.file("a", "/media/image/cover").is_none());
            assert!(offline.pass().await.unwrap());
            assert!(!drive.exists());

            std::fs::rename(&unplugged, &drive).unwrap();
            assert!(!offline.pass().await.unwrap());
            assert_eq!(offline.snapshot("a", "owner").unwrap().saved.len(), 1);

            // Resetting to the default folder while the drive is missing drops unreachable records.
            std::fs::rename(&drive, &unplugged).unwrap();
            let offline = Device::open(&device.data, &device.server, &device.notices);
            offline.move_to(None).await.unwrap();
            let snapshot = offline.snapshot("a", "owner").unwrap();
            assert!(snapshot.saved.is_empty());
            assert!(snapshot.waiting.is_empty());
            assert_eq!(device.files(), NOTHING);
        });
    }

    #[test]
    fn gives_up_tracks_the_server_does_not_have() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            let tracks = vec![track("1", "nowhere"), track("2", "f2")];
            device.offline.save("a", "owner", tracks, FREE).unwrap();
            assert!(!device.offline.pass().await.unwrap());
            let snapshot = device.offline.snapshot("a", "owner").unwrap();
            assert!(snapshot.waiting.is_empty());
            assert_eq!(snapshot.saved[0].id, "2");
            assert!(device.notices.lock().unwrap().contains(&Notice::Missing));
        });
    }

    #[test]
    fn stops_the_download_of_a_removed_track() {
        tauri::async_runtime::block_on(async {
            let device = Device::new();
            device.server.hangs.store(true, Ordering::SeqCst);
            let offline = device.offline.clone();
            offline
                .save("a", "owner", vec![track("1", "f1")], FREE)
                .unwrap();
            let pass = tauri::async_runtime::spawn({
                let offline = offline.clone();
                async move { offline.pass().await.unwrap() }
            });
            while offline.current.lock().unwrap().is_none() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
            offline.remove("a", "owner", &["1".into()]).unwrap();
            let interrupted = tokio::time::timeout(Duration::from_secs(5), pass)
                .await
                .expect("the download stops")
                .unwrap();
            assert!(!interrupted);
            assert_eq!(device.files(), NOTHING);
        });
    }

    #[test]
    fn accepts_only_media_paths() {
        assert_eq!(file_name("/media/audio/a-1_b").unwrap(), "a-1_b.media");
        assert_eq!(file_name("/media/image/a").unwrap(), "a.image");
        for path in [
            "/media/audio/",
            "/media/audio/../x",
            "/media/audio/a/b",
            "/media/video/a",
            "/media/audio/%2e",
            "a",
        ] {
            assert_eq!(file_name(path), None, "{path}");
        }
        assert!(check(&[track("1", "f1")]).is_ok());
        assert!(check(&[track("../1", "f1")]).is_err());
        let mut image_as_audio = track("1", "f1");
        image_as_audio.path = "/media/image/cover".into();
        assert!(check(&[image_as_audio]).is_err());
    }
}

//! The music saved on this device, which the host owns: it keeps the record of it in SQLite and
//! its files in the app's data directory or a folder the user chose, and downloads what waits
//! whether or not a page shows it. Pages choose tracks and show what the host reports.

mod database;
mod downloads;
mod folder;
mod library;

use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Notify;
use url::Url;

use crate::auth::{
    AuthError,
    accounts::{Accounts, parse_profile},
};
use database::Database;
use downloads::{Download, Source};
use folder::{Folder, Progress};

/// Left free on the device.
const RESERVED_BYTES: u64 = 500_000_000;

/// A track of the library as it is saved, with paths such as `/media/audio/{id}`.
#[derive(Clone, Debug, Deserialize)]
pub struct OfflineTrack {
    pub id: String,
    pub path: String,
    pub bytes: u64,
    /// In ascending order.
    pub images: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SavedTrack {
    pub id: String,
    pub url: String,
    pub bytes: u64,
}

#[derive(Debug, Default, Serialize)]
pub struct Snapshot {
    pub saved: Vec<SavedTrack>,
    pub waiting: Vec<String>,
}

#[derive(Debug, thiserror::Error, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum OfflineError {
    #[error("{needed} bytes are needed and {free} are free")]
    Full { needed: u64, free: u64 },
    #[error("the folder holds something else")]
    InUse,
    #[error("the folder of the saved music cannot be reached")]
    Unavailable,
    #[error("{message}")]
    Failed { message: String },
}

impl OfflineError {
    fn failed(error: impl ToString) -> Self {
        Self::Failed {
            message: error.to_string(),
        }
    }
}

impl From<AuthError> for OfflineError {
    fn from(error: AuthError) -> Self {
        Self::failed(error)
    }
}

impl From<rusqlite::Error> for OfflineError {
    fn from(error: rusqlite::Error) -> Self {
        Self::failed(error)
    }
}

impl From<std::io::Error> for OfflineError {
    fn from(error: std::io::Error) -> Self {
        Self::failed(error)
    }
}

/// What the host tells the pages about a profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// Tracks were chosen, saved or removed.
    Changed,
    /// The device is out of storage, so the waiting tracks were given up.
    Full,
    /// The server does not have the files of some tracks, so they were given up.
    Missing,
}

#[derive(Clone, Serialize)]
struct Event<'a> {
    account: &'a str,
    profile: &'a str,
    reason: Option<&'static str>,
}

fn safe_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// The name of the file that stores a media path, and nothing for any other path.
fn file_name(path: &str) -> Option<String> {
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
    folder: Folder,
    /// Whether the folder could be reached when that last mattered.
    reachable: AtomicBool,
    /// Held by whatever writes files: the downloads, or a move of them all.
    writing: tokio::sync::Mutex<()>,
    source: S,
    tell: Tell,
    wake: Notify,
    current: Mutex<Option<Download>>,
    /// Held while files are removed, so that a download does not count on one that is going.
    files: Mutex<()>,
}

/// The offline music and libraries of every account on this device.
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

    /// Whether the files can be reached. Once they can be again, the record is checked and the
    /// pages learn of it. Until then the record stays as it is.
    fn reach(&self) -> Result<bool, OfflineError> {
        let available = self.folder.is_available();
        if self.reachable.swap(available, Ordering::SeqCst) != available {
            if available {
                self.reconcile()?;
            }
            self.tell_all()?;
        }
        Ok(available)
    }

    fn tell_all(&self) -> Result<(), OfflineError> {
        for (account, profile) in self.database.profiles()? {
            (self.tell)(&account, &profile, Notice::Changed);
        }
        Ok(())
    }

    /// Moves the files to a folder inside `parent`, or back to the data directory without one.
    /// The old place stays in use until the new one has everything.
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
        self.wake.notify_one();
        result
    }

    fn relocate(&self, parent: Option<&Path>) -> Result<(), OfflineError> {
        let target = self.folder.prepare(parent)?;
        if target == self.folder.path() {
            return Ok(());
        }
        // Files that cannot be reached are given up, and fetched again into the new folder.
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

    /// Makes the record and the files agree, which an app that was killed leaves apart.
    fn reconcile(&self) -> Result<(), OfflineError> {
        let mut known = HashSet::new();
        for (account, path) in self.database.files()? {
            match self.path(&account, &path) {
                Some(file) if file.is_file() => {
                    known.insert(file);
                }
                _ => self.database.forget_file(&account, &path)?,
            }
        }
        self.database.queue_lost()?;
        for account in std::fs::read_dir(self.folder.path())? {
            for entry in std::fs::read_dir(account?.path()).into_iter().flatten() {
                let entry = entry?.path();
                // In a folder the user can see, only what is surely the app's own goes.
                let own = !self.folder.is_chosen() || entry.is_file() && folder::is_media(&entry);
                if known.contains(&entry) || !own {
                    continue;
                }
                // Unfinished downloads, and what releases without the database left here.
                let removed = if entry.is_dir() {
                    std::fs::remove_dir_all(&entry)
                } else {
                    std::fs::remove_file(&entry)
                };
                if let Err(error) = removed {
                    eprintln!("could not remove {}: {error}", entry.display());
                }
            }
        }
        self.remove_unneeded()
    }

    /// Where the file of a media path is stored.
    fn path(&self, account: &str, path: &str) -> Option<PathBuf> {
        Some(self.folder.path().join(account).join(file_name(path)?))
    }

    /// The stored file of a media path and its content type.
    pub fn file(&self, account: &str, path: &str) -> Option<(PathBuf, String)> {
        if !self.reachable.load(Ordering::SeqCst) {
            return None;
        }
        let content_type = self.database.file(account, path).ok()??;
        Some((self.path(account, path)?, content_type))
    }

    /// Whether `source` is the URL of a saved playback file of `account`.
    pub fn owns(&self, account: &str, source: &str) -> bool {
        let Some(file) = Url::parse(source)
            .ok()
            .and_then(|url| url.to_file_path().ok())
        else {
            return false;
        };
        file.file_stem()
            .and_then(|id| id.to_str())
            .and_then(|id| self.path(account, &format!("/media/audio/{id}")))
            .is_some_and(|expected| file == expected)
    }

    /// What a profile has saved, or nothing while the files cannot be reached.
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
        let needed: u64 = tracks.iter().map(|track| track.bytes).sum();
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

    /// Follows the library after a sync and resumes downloads.
    pub fn update(
        &self,
        account: &str,
        profile: &str,
        gone: &[String],
        current: &[OfflineTrack],
    ) -> Result<(), OfflineError> {
        check(current)?;
        if self.database.follow(account, profile, gone, current)? {
            (self.tell)(account, profile, Notice::Changed);
            self.remove_unneeded()?;
        }
        self.wake.notify_one();
        Ok(())
    }

    /// Removes everything of an account that signed out.
    pub fn forget(&self, account: &str) -> Result<(), OfflineError> {
        self.database.forget_account(account)?;
        self.stop(|download| download.account == account);
        self.remove_unneeded()
    }

    fn remove_unneeded(&self) -> Result<(), OfflineError> {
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
                    // It may be playing. It stays on record, and the next cleanup tries again.
                    eprintln!("could not remove {}: {error}", file.display());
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

/// Opens the offline store of the app and begins to download what waits.
pub fn start(app: &AppHandle, data: &Path, accounts: Accounts) -> Result<Offline, OfflineError> {
    let handle = app.clone();
    let offline = Offline::open(data, accounts, move |account, profile, notice| {
        let (event, reason) = match notice {
            Notice::Changed => ("offline://changed", None),
            Notice::Full => ("offline://failed", Some("full")),
            Notice::Missing => ("offline://failed", Some("missing")),
        };
        let _ = handle.emit(
            event,
            Event {
                account,
                profile,
                reason,
            },
        );
    })?;
    tauri::async_runtime::spawn(offline.clone().run());
    Ok(offline)
}

/// Runs `action` on the store for an account the device is signed in to.
async fn run<T: Send + 'static>(
    offline: &Offline,
    accounts: &Accounts,
    account: String,
    profile: String,
    action: impl FnOnce(&Offline, &str, &str) -> Result<T, OfflineError> + Send + 'static,
) -> Result<T, OfflineError> {
    accounts.session(&account)?;
    parse_profile(&profile)?;
    let offline = offline.clone();
    tauri::async_runtime::spawn_blocking(move || action(&offline, &account, &profile))
        .await
        .map_err(OfflineError::failed)?
}

/// Where the music saved on this device is, as the settings show it.
#[derive(Debug, Serialize)]
pub struct FolderState {
    path: PathBuf,
    /// Whether the user chose it.
    chosen: bool,
    available: bool,
    moving: Option<Progress>,
}

/// Nothing where the system does not let an app keep its files in any folder.
#[tauri::command]
pub async fn offline_folder(offline: State<'_, Offline>) -> Result<Option<FolderState>, ()> {
    let folder = &offline.folder;
    Ok(cfg!(target_os = "windows").then(|| FolderState {
        path: folder.path(),
        chosen: folder.is_chosen(),
        available: folder.is_available(),
        moving: *folder.moving.lock().expect("no move panics"),
    }))
}

/// Asks for a folder and moves the saved music into it. It tells whether one was picked.
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn offline_folder_choose(
    window: tauri::WebviewWindow,
    offline: State<'_, Offline>,
    title: String,
) -> Result<bool, OfflineError> {
    use tauri_plugin_dialog::DialogExt;

    let (picked, folder) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .pick_folder(move |folder| {
            let _ = picked.send(folder);
        });
    let Some(folder) = folder.await.map_err(OfflineError::failed)? else {
        return Ok(false);
    };
    let folder = folder.into_path().map_err(OfflineError::failed)?;
    offline.move_to(Some(folder)).await?;
    Ok(true)
}

/// Moves the saved music back to where it is without a choice.
#[cfg(target_os = "windows")]
#[tauri::command]
pub async fn offline_folder_reset(offline: State<'_, Offline>) -> Result<(), OfflineError> {
    offline.move_to(None).await
}

#[tauri::command]
pub async fn offline_snapshot(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
) -> Result<Snapshot, OfflineError> {
    run(&offline, &accounts, account, profile, Offline::snapshot).await
}

#[tauri::command]
pub async fn offline_save(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    tracks: Vec<OfflineTrack>,
) -> Result<(), OfflineError> {
    run(
        &offline,
        &accounts,
        account,
        profile,
        |offline, account, profile| {
            if !offline.reach()? {
                return Err(OfflineError::Unavailable);
            }
            let free = fs4::available_space(offline.folder.path())?;
            offline.save(account, profile, tracks, free)
        },
    )
    .await
}

#[tauri::command]
pub async fn offline_remove(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    ids: Vec<String>,
) -> Result<(), OfflineError> {
    run(
        &offline,
        &accounts,
        account,
        profile,
        move |offline, account, profile| offline.remove(account, profile, &ids),
    )
    .await
}

#[tauri::command]
pub async fn offline_update(
    offline: State<'_, Offline>,
    accounts: State<'_, Accounts>,
    account: String,
    profile: String,
    gone: Vec<String>,
    current: Vec<OfflineTrack>,
) -> Result<(), OfflineError> {
    run(
        &offline,
        &accounts,
        account,
        profile,
        move |offline, account, profile| offline.update(account, profile, &gone, &current),
    )
    .await
}

#[cfg(test)]
mod tests {
    use std::{
        collections::HashMap,
        sync::atomic::{AtomicBool, Ordering},
        time::Duration,
    };

    use super::{downloads::DownloadError, *};

    const FREE: u64 = RESERVED_BYTES + 1_000;

    /// A server with some files, which may be away or keep requests open.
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
            assert!(offline.owns("a", url));
            assert!(!offline.owns("b", url));
            assert!(!offline.owns("a", "file:///C:/Windows/win.ini"));
            assert!(!offline.owns("a", "https://streamist.example/media/audio/f1"));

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
        // Waiting tracks count as well, though their files are not there yet.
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
    fn goes_on_when_the_server_is_back_or_the_app_starts_again() {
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

            // What a killed app and earlier releases left behind goes.
            let directory = device.data.join("offline/a");
            std::fs::create_dir_all(directory.join("user")).unwrap();
            std::fs::write(directory.join("user/track.media"), "old").unwrap();
            std::fs::write(directory.join("f1.media.download"), "o").unwrap();
            device.server.away.store(false, Ordering::SeqCst);
            let restarted = Device::open(&device.data, &device.server, &device.notices);
            assert_eq!(device.files(), NOTHING);
            assert!(!restarted.pass().await.unwrap());
            assert_eq!(device.files(), ["cover.image", "f1.media"]);

            // A file that disappeared is fetched again.
            std::fs::remove_file(directory.join("f1.media")).unwrap();
            let restarted = Device::open(&device.data, &device.server, &device.notices);
            assert_eq!(restarted.snapshot("a", "owner").unwrap().waiting, ["1"]);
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
            assert!(offline.owns("a", &saved[0].url));

            // It is still there after a restart, which removes nothing that is not the app's.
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
            // Another installation's folder has a marker too, with its own name in it.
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
            // Nothing is offered or downloaded, and nothing is forgotten.
            assert!(offline.snapshot("a", "owner").unwrap().saved.is_empty());
            assert!(offline.file("a", "/media/image/cover").is_none());
            assert!(offline.pass().await.unwrap());
            assert!(!drive.exists());

            std::fs::rename(&unplugged, &drive).unwrap();
            assert!(!offline.pass().await.unwrap());
            assert_eq!(offline.snapshot("a", "owner").unwrap().saved.len(), 1);

            // Moving on without the drive downloads the music again.
            std::fs::rename(&drive, &unplugged).unwrap();
            let offline = Device::open(&device.data, &device.server, &device.notices);
            offline.move_to(None).await.unwrap();
            assert_eq!(offline.snapshot("a", "owner").unwrap().waiting, ["1"]);
            offline.pass().await.unwrap();
            assert_eq!(device.files(), ["cover.image", "f1.media"]);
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

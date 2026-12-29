//! Manages the offline media storage directory: either the default app data directory or a
//! user-selected folder (potentially on removable storage). The SQLite database stays in the app
//! data directory and stores relative media paths, so relocating files does not alter DB records.

use std::{
    ffi::OsStr,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Mutex, RwLock},
};

use serde::{Deserialize, Serialize};

use super::{OfflineError, RESERVED_BYTES};

/// Dedicated subdirectory created inside a user-selected folder to isolate app-managed files.
const NAME: &str = "Streamist Offline";

/// Ownership marker file identifying this installation, preventing collisions with other
/// installations and detecting when a removable drive is disconnected.
const MARKER: &str = ".streamist";

const CONFIG: &str = "offline-folder.json";

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Config {
    chosen: Option<PathBuf>,
    /// Previous storage folders pending cleanup after a relocation.
    left: Vec<PathBuf>,
    /// Content of this installation's ownership markers; `None` for the path of its data directory.
    /// Set when that directory moves, since a marker on a disconnected drive cannot be rewritten.
    #[serde(skip_serializing_if = "Option::is_none")]
    marker: Option<String>,
}

impl Config {
    fn read(data: &Path) -> std::io::Result<Self> {
        match std::fs::read(data.join(CONFIG)) {
            // Fall back to default config on corruption so the app can still start.
            Ok(config) => Ok(serde_json::from_slice(&config).unwrap_or_else(|error| {
                log::warn!("could not read {CONFIG}: {error}");
                Self::default()
            })),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }

    /// Writes atomically via temp file + rename so a crash never leaves a truncated config.
    fn write(&self, data: &Path) -> std::io::Result<()> {
        let path = data.join(CONFIG);
        let unfinished = path.with_added_extension("new");
        let mut file = std::fs::File::create(&unfinished)?;
        file.write_all(&serde_json::to_vec(self)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&unfinished, &path)
    }
}

/// Byte progress of an active folder relocation.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

pub struct Folder {
    data: PathBuf,
    config: RwLock<Config>,
    pub moving: Mutex<Option<Progress>>,
}

/// Returns `true` if `file` has an app-managed offline media extension.
pub fn is_media(file: &Path) -> bool {
    let extension = file.extension().and_then(OsStr::to_str);
    matches!(extension, Some("media" | "image" | "download"))
}

/// Returns the default storage folder of the app data directory `data`.
fn default_folder(data: &Path) -> PathBuf {
    data.join("offline")
}

/// Returns the marker of an installation whose app data directory is and always was `data`.
fn default_marker(data: &Path) -> String {
    data.to_string_lossy().into_owned()
}

/// Prepares the app data directory `from` for its move to `to`, so that this installation still owns
/// a user-selected folder afterwards. Harmless if the move then fails.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn prepare_data_move(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.join(CONFIG).exists() {
        return Ok(());
    }
    let mut config = Config::read(from)?;
    config.marker.get_or_insert_with(|| default_marker(from));
    for left in &mut config.left {
        if *left == default_folder(from) {
            *left = default_folder(to);
        }
    }
    config.write(from)
}

impl Folder {
    pub fn open(data: &Path) -> std::io::Result<Self> {
        let folder = Self {
            data: data.to_owned(),
            config: RwLock::new(Config::read(data)?),
            moving: Mutex::default(),
        };
        if !folder.is_chosen() {
            std::fs::create_dir_all(folder.default())?;
        }
        Ok(folder)
    }

    fn default(&self) -> PathBuf {
        default_folder(&self.data)
    }

    pub fn is_chosen(&self) -> bool {
        self.config
            .read()
            .expect("no change panics")
            .chosen
            .is_some()
    }

    pub fn path(&self) -> PathBuf {
        let config = self.config.read().expect("no change panics");
        config.chosen.clone().unwrap_or_else(|| self.default())
    }

    /// Returns `true` if the configured storage folder is currently accessible and owned by this install.
    pub fn is_available(&self) -> bool {
        let config = self.config.read().expect("no change panics");
        config
            .chosen
            .as_ref()
            .is_none_or(|path| self.owns(&config, path))
    }

    fn marker(&self, config: &Config) -> String {
        let marker = config.marker.clone();
        marker.unwrap_or_else(|| default_marker(&self.data))
    }

    fn owns(&self, config: &Config, path: &Path) -> bool {
        std::fs::read(path.join(MARKER))
            .is_ok_and(|marker| marker == self.marker(config).as_bytes())
    }

    /// Creates and marks the target offline folder inside `parent`, or prepares the default folder if `None`.
    pub fn prepare(&self, parent: Option<&Path>) -> Result<PathBuf, OfflineError> {
        let Some(parent) = parent else {
            let path = self.default();
            std::fs::create_dir_all(&path)?;
            return Ok(path);
        };
        let config = self.config.read().expect("no change panics");
        if self.owns(&config, parent) {
            return Ok(parent.to_owned());
        }
        let path = parent.join(NAME);
        if !self.owns(&config, &path) {
            std::fs::create_dir_all(&path)?;
            if std::fs::read_dir(&path)?.next().is_some() {
                return Err(OfflineError::InUse);
            }
            std::fs::write(path.join(MARKER), self.marker(&config))?;
        }
        Ok(path)
    }

    /// Switches the active storage folder to `path`, queuing the previous folder for cleanup.
    pub fn switch(&self, path: &Path) -> std::io::Result<()> {
        let before = self.path();
        self.change(|config| {
            config.chosen = (path != self.default()).then(|| path.to_owned());
            config.left.push(before);
            config.left.retain(|left| left != path);
        })
    }

    /// Attempts to clean up previously abandoned storage folders.
    pub fn clear_left(&self) {
        let config = self.config.read().expect("no change panics").clone();
        if config.left.is_empty() {
            return;
        }
        let remaining: Vec<_> = config
            .left
            .iter()
            .filter(|path| {
                // Keep entries on disconnected drives queued until the drive reconnects.
                !(**path == self.default() || self.owns(&config, path)) || !self.clear(path)
            })
            .cloned()
            .collect();
        if let Err(error) = self.change(|config| config.left = remaining) {
            log::error!("could not record the offline folder: {error}");
        }
    }

    /// Deletes app-managed media files in `path` and removes empty directories. Returns `true` if
    /// all managed files were removed (in-use files playing on Windows cannot be deleted yet).
    pub fn clear(&self, path: &Path) -> bool {
        let mut cleared = true;
        for account in std::fs::read_dir(path).into_iter().flatten().flatten() {
            let account = account.path();
            for file in std::fs::read_dir(&account).into_iter().flatten().flatten() {
                let file = file.path();
                if is_media(&file)
                    && let Err(error) = std::fs::remove_file(&file)
                {
                    log::warn!("could not remove {}: {error}", file.display());
                    cleared = false;
                }
            }
            // Remove account subdirectory only if empty.
            let _ = std::fs::remove_dir(account);
        }
        if cleared {
            let _ = std::fs::remove_file(path.join(MARKER));
            let _ = std::fs::remove_dir(path);
        }
        cleared
    }

    fn change(&self, change: impl FnOnce(&mut Config)) -> std::io::Result<()> {
        let mut config = self.config.write().expect("no change panics");
        let mut changed = config.clone();
        change(&mut changed);
        changed.write(&self.data)?;
        *config = changed;
        Ok(())
    }

    /// Hard-links (on the same volume) or copies `files` into `target`, skipping missing files.
    pub fn copy(&self, files: &[PathBuf], target: &Path) -> Result<(), OfflineError> {
        let source = self.path();
        let files: Vec<_> = files
            .iter()
            .filter_map(|file| {
                let size = std::fs::metadata(source.join(file)).ok()?.len();
                Some((file, size))
            })
            .collect();
        let mut progress = Progress {
            done: 0,
            total: files.iter().map(|(_, size)| size).sum(),
        };
        let mut space_checked = false;
        for (file, size) in files {
            *self.moving.lock().expect("no move panics") = Some(progress);
            let (from, to) = (source.join(file), target.join(file));
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent)?;
            }
            match std::fs::remove_file(&to) {
                Err(error) if error.kind() != ErrorKind::NotFound => {
                    return Err(error.into());
                }
                _ => {}
            }
            if std::fs::hard_link(&from, &to).is_err() {
                if !space_checked {
                    let needed = progress.total - progress.done;
                    let free = fs4::available_space(target)?.saturating_sub(RESERVED_BYTES);
                    if needed > free {
                        return Err(OfflineError::Full { needed, free });
                    }
                    space_checked = true;
                }
                match std::fs::copy(&from, &to) {
                    // Source track was removed concurrently.
                    Err(error) if error.kind() == ErrorKind::NotFound && !from.exists() => {}
                    Err(error) => {
                        return Err(error.into());
                    }
                    Ok(_) => {
                        std::fs::File::options().write(true).open(&to)?.sync_all()?;
                    }
                }
            }
            progress.done += size;
        }
        *self.moving.lock().expect("no move panics") = Some(progress);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn owns_a_chosen_folder_after_the_data_moves() {
        let root = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
        let (before, after) = (root.join("before"), root.join("after"));
        let (drive, unplugged) = (root.join("drive"), root.join("unplugged"));
        for path in [&before, &drive] {
            std::fs::create_dir_all(path).unwrap();
        }
        let folder = Folder::open(&before).unwrap();
        let chosen = folder.prepare(Some(&drive)).unwrap();
        folder.switch(&chosen).unwrap();
        // A file that was playing when the user chose the folder.
        std::fs::create_dir_all(before.join("offline/a")).unwrap();
        std::fs::write(before.join("offline/a/f1.media"), "one").unwrap();

        // The drive can be missing while the data moves.
        std::fs::rename(&drive, &unplugged).unwrap();
        prepare_data_move(&before, &after).unwrap();
        std::fs::rename(&before, &after).unwrap();
        let folder = Folder::open(&after).unwrap();
        assert!(!folder.is_available());
        std::fs::rename(&unplugged, &drive).unwrap();
        assert!(folder.is_available());
        assert_eq!(folder.path(), chosen);

        folder.clear_left();
        assert!(!after.join("offline").exists());
        assert!(folder.config.read().unwrap().left.is_empty());

        // The same installation still recognizes and marks folders alike.
        assert_eq!(folder.prepare(Some(&drive)).unwrap(), chosen);
        let other = root.join("other");
        let other = folder.prepare(Some(&other)).unwrap();
        folder.switch(&other).unwrap();
        assert!(Folder::open(&after).unwrap().is_available());
        std::fs::remove_dir_all(root).unwrap();
    }
}

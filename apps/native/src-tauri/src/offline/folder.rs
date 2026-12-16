//! Where the media files are: in the app's data directory, or in a folder that the user chose,
//! which may be on a drive that is not always there. The record of them stays in the data
//! directory and names files without their folder, so moving them does not change it.

use std::{
    ffi::OsStr,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Mutex, RwLock},
};

use serde::{Deserialize, Serialize};

use super::{OfflineError, RESERVED_BYTES};

/// The folder made inside the one the user picks, so that nothing else is ever in it.
const NAME: &str = "Streamist Offline";

/// Marks that folder, and says which installation it belongs to: another one would take the files
/// for its own leftovers. Without it the folder is not used, as when its drive is missing.
const MARKER: &str = ".streamist";

const CONFIG: &str = "offline-folder.json";

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Config {
    chosen: Option<PathBuf>,
    /// Folders the files were moved out of that could not be emptied yet.
    left: Vec<PathBuf>,
}

/// Bytes of the files being moved.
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

/// Whether the app itself gave a file this name.
pub fn is_media(file: &Path) -> bool {
    let extension = file.extension().and_then(OsStr::to_str);
    matches!(extension, Some("media" | "image" | "download"))
}

impl Folder {
    pub fn open(data: &Path) -> std::io::Result<Self> {
        let config = match std::fs::read(data.join(CONFIG)) {
            // Without the choice the music is fetched again, which beats an app that will not start.
            Ok(config) => serde_json::from_slice(&config).unwrap_or_else(|error| {
                eprintln!("could not read {CONFIG}: {error}");
                Config::default()
            }),
            Err(error) if error.kind() == ErrorKind::NotFound => Config::default(),
            Err(error) => return Err(error),
        };
        let folder = Self {
            data: data.to_owned(),
            config: RwLock::new(config),
            moving: Mutex::default(),
        };
        if !folder.is_chosen() {
            std::fs::create_dir_all(folder.default())?;
        }
        Ok(folder)
    }

    fn default(&self) -> PathBuf {
        self.data.join("offline")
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

    /// Whether the files can be reached now.
    pub fn is_available(&self) -> bool {
        let config = self.config.read().expect("no change panics");
        config.chosen.as_ref().is_none_or(|path| self.owns(path))
    }

    fn marker(&self) -> Vec<u8> {
        self.data.to_string_lossy().into_owned().into_bytes()
    }

    fn owns(&self, path: &Path) -> bool {
        std::fs::read(path.join(MARKER)).is_ok_and(|marker| marker == self.marker())
    }

    /// Makes the folder for the files in `parent`, or in the data directory without one.
    pub fn prepare(&self, parent: Option<&Path>) -> Result<PathBuf, OfflineError> {
        let Some(parent) = parent else {
            let path = self.default();
            std::fs::create_dir_all(&path)?;
            return Ok(path);
        };
        if self.owns(parent) {
            return Ok(parent.to_owned());
        }
        let path = parent.join(NAME);
        if !self.owns(&path) {
            std::fs::create_dir_all(&path)?;
            if std::fs::read_dir(&path)?.next().is_some() {
                return Err(OfflineError::InUse);
            }
            std::fs::write(path.join(MARKER), self.marker())?;
        }
        Ok(path)
    }

    /// Records `path` as the folder in use. The one before it remains to be emptied.
    pub fn switch(&self, path: &Path) -> std::io::Result<()> {
        let before = self.path();
        self.change(|config| {
            config.chosen = (path != self.default()).then(|| path.to_owned());
            config.left.push(before);
            config.left.retain(|left| left != path);
        })
    }

    /// Empties the folders the files were moved out of, as far as that is possible now.
    pub fn clear_left(&self) {
        let left = self.config.read().expect("no change panics").left.clone();
        if left.is_empty() {
            return;
        }
        let remaining: Vec<_> = left
            .into_iter()
            .filter(|path| {
                // A folder whose drive is missing waits for it.
                !(*path == self.default() || self.owns(path)) || !self.clear(path)
            })
            .collect();
        if let Err(error) = self.change(|config| config.left = remaining) {
            eprintln!("could not record the offline folder: {error}");
        }
    }

    /// Removes the media files of a folder, and the folder once it is empty. It tells whether
    /// none remain; one that plays cannot be removed yet.
    pub fn clear(&self, path: &Path) -> bool {
        let mut cleared = true;
        for account in std::fs::read_dir(path).into_iter().flatten().flatten() {
            let account = account.path();
            for file in std::fs::read_dir(&account).into_iter().flatten().flatten() {
                let file = file.path();
                if is_media(&file)
                    && let Err(error) = std::fs::remove_file(&file)
                {
                    eprintln!("could not remove {}: {error}", file.display());
                    cleared = false;
                }
            }
            // Only an empty folder goes.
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
        // The file is replaced whole: half of it would lose track of the music.
        let path = self.data.join(CONFIG);
        let unfinished = path.with_added_extension("new");
        let mut file = std::fs::File::create(&unfinished)?;
        file.write_all(&serde_json::to_vec(&changed)?)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&unfinished, &path)?;
        *config = changed;
        Ok(())
    }

    /// Puts `files`, named from either folder, into `target` as well. Where both are on one drive
    /// nothing is copied. Files that are gone are left out.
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
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(error.into()),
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
                    // Its track was removed meanwhile.
                    Err(error) if error.kind() == ErrorKind::NotFound && !from.exists() => {}
                    Err(error) => return Err(error.into()),
                    Ok(_) => std::fs::File::options().write(true).open(&to)?.sync_all()?,
                }
            }
            progress.done += size;
        }
        *self.moving.lock().expect("no move panics") = Some(progress);
        Ok(())
    }
}

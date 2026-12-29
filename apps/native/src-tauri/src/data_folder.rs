//! Locates the app's data on Windows: `data` in the app's folder in `%LOCALAPPDATA%`. Nothing in it is
//! of use on another PC (saved music, the library replica, accounts whose keys cannot leave this
//! PC), so it must not be in `%APPDATA%`, which roaming profiles synchronize. Versions up to 0.12
//! kept it there; the first start of a later one moves it.

use std::{
    fs::File,
    io::{ErrorKind, Result},
    path::{Path, PathBuf},
};

use tauri::{AppHandle, Manager};

use crate::offline;

/// Returns the data folder, after moving the data of an earlier version into it.
pub fn open(app: &AppHandle) -> tauri::Result<PathBuf> {
    let path = app.path();
    let local = path.app_local_data_dir()?.join("data");
    Ok(settle(path.app_data_dir()?, local))
}

/// Returns `local`, or `roaming` if its data could not be moved, which the next start tries again.
/// The move is all or nothing, so the database never gets separated from its write-ahead log.
fn settle(roaming: PathBuf, local: PathBuf) -> PathBuf {
    if local.exists() || !roaming.exists() {
        return local;
    }
    match relocate(&roaming, &local) {
        Ok(()) => local,
        Err(error) => {
            log::error!("could not move the data out of the roaming folder: {error}");
            roaming
        }
    }
}

fn relocate(roaming: &Path, local: &Path) -> Result<()> {
    offline::prepare_data_move(roaming, local)?;
    if let Some(parent) = local.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match std::fs::rename(roaming, local) {
        // `%APPDATA%` can be redirected to another drive or a server.
        Err(error) if error.kind() == ErrorKind::CrossesDevices => copy_over(roaming, local),
        result => result,
    }
}

/// Moves `from` to `to` on another volume; `to` appears only once everything is copied.
fn copy_over(from: &Path, to: &Path) -> Result<()> {
    let unfinished = to.with_added_extension("new");
    match std::fs::remove_dir_all(&unfinished) {
        Err(error) if error.kind() != ErrorKind::NotFound => {
            return Err(error);
        }
        _ => {}
    }
    if let Err(error) = copy(from, &unfinished).and_then(|()| std::fs::rename(&unfinished, to)) {
        let _ = std::fs::remove_dir_all(&unfinished);
        return Err(error);
    }
    if let Err(error) = std::fs::remove_dir_all(from) {
        log::warn!("could not remove the data from the roaming folder: {error}");
    }
    Ok(())
}

fn copy(from: &Path, to: &Path) -> Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), &target)?;
            File::options().write(true).open(&target)?.sync_all()?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folders {
        root: PathBuf,
        roaming: PathBuf,
        local: PathBuf,
    }

    impl Folders {
        fn new() -> Self {
            let root = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            let (roaming, local) = (root.join("roaming/app"), root.join("local/app/data"));
            std::fs::create_dir_all(roaming.join("offline/a")).unwrap();
            std::fs::write(roaming.join("offline.db"), "database").unwrap();
            std::fs::write(roaming.join("offline/a/f1.media"), "one").unwrap();
            Self {
                root,
                roaming,
                local,
            }
        }

        fn settle(&self) -> PathBuf {
            settle(self.roaming.clone(), self.local.clone())
        }

        fn assert_moved(&self) {
            let read = |file: &str| std::fs::read_to_string(self.local.join(file)).unwrap();
            assert_eq!(read("offline.db"), "database");
            assert_eq!(read("offline/a/f1.media"), "one");
            assert!(!self.roaming.exists());
        }
    }

    impl Drop for Folders {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn moves_the_data_of_an_earlier_version_once() {
        let folders = Folders::new();
        assert_eq!(folders.settle(), folders.local);
        folders.assert_moved();

        // An earlier version that ran again must not replace the data in use.
        std::fs::create_dir(&folders.roaming).unwrap();
        std::fs::write(folders.roaming.join("offline.db"), "older").unwrap();
        assert_eq!(folders.settle(), folders.local);
        let database = std::fs::read_to_string(folders.local.join("offline.db")).unwrap();
        assert_eq!(database, "database");
    }

    #[test]
    fn starts_in_the_local_folder_without_earlier_data() {
        let folders = Folders::new();
        std::fs::remove_dir_all(&folders.roaming).unwrap();
        assert_eq!(folders.settle(), folders.local);
        assert!(!folders.local.exists());
    }

    #[test]
    fn copies_to_another_volume() {
        let folders = Folders::new();
        // Left by a copy that was interrupted.
        let unfinished = folders.root.join("local/app/data.new");
        std::fs::create_dir_all(&unfinished).unwrap();
        std::fs::write(unfinished.join("partial"), "").unwrap();

        copy_over(&folders.roaming, &folders.local).unwrap();
        folders.assert_moved();
        assert!(!unfinished.exists());
        assert!(!folders.local.join("partial").exists());
    }

    #[test]
    fn keeps_using_the_roaming_folder_until_it_can_move() {
        let folders = Folders::new();
        // A file where the parent of the target belongs makes the move fail.
        std::fs::create_dir_all(folders.root.join("local")).unwrap();
        std::fs::write(folders.root.join("local/app"), "").unwrap();
        assert_eq!(folders.settle(), folders.roaming);
        assert!(folders.roaming.join("offline/a/f1.media").is_file());

        std::fs::remove_file(folders.root.join("local/app")).unwrap();
        assert_eq!(folders.settle(), folders.local);
        folders.assert_moved();
    }
}

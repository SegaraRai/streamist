//! Files kept after they played, so that playing them again fetches nothing. The files are all
//! there is to it: a file is there whole or not at all, and its time says when it last played.

use std::{
    fs::File,
    io::{Result, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

use crate::offline::{RESERVED_BYTES, file_name};

use super::MediaRef;

/// The extension of a file being written.
const UNFINISHED: &str = "new";

pub struct Cache {
    folder: PathBuf,
    limit: u64,
    /// Held while files are added or removed.
    changing: Mutex<()>,
}

struct Kept {
    file: PathBuf,
    bytes: u64,
    used: SystemTime,
}

impl Cache {
    pub fn open(folder: PathBuf, limit: u64) -> Result<Self> {
        std::fs::create_dir_all(&folder)?;
        let cache = Self {
            folder,
            limit,
            changing: Mutex::default(),
        };
        for kept in cache.files() {
            // Left by an app that was killed.
            if kept.file.extension().is_some_and(|it| it == UNFINISHED) {
                let _ = std::fs::remove_file(kept.file);
            }
        }
        Ok(cache)
    }

    fn path(&self, media: &MediaRef) -> Option<PathBuf> {
        let name = file_name(&media.path)?;
        Some(self.folder.join(&media.account).join(name))
    }

    fn files(&self) -> Vec<Kept> {
        let entries = |path: &Path| std::fs::read_dir(path).into_iter().flatten().flatten();
        entries(&self.folder)
            .flat_map(|account| entries(&account.path()))
            .filter_map(|entry| {
                let metadata = entry.metadata().ok()?;
                Some(Kept {
                    file: entry.path(),
                    bytes: metadata.len(),
                    used: metadata.modified().ok()?,
                })
            })
            .collect()
    }

    /// Opens a file that is kept, which counts as playing it. It stays readable when it is
    /// removed meanwhile.
    pub fn get(&self, media: &MediaRef) -> Option<File> {
        let path = self.path(media)?;
        let file = File::options().read(true).write(true).open(path).ok()?;
        let _ = file.set_modified(SystemTime::now());
        Some(file)
    }

    /// Keeps a whole file, if there is room and it is still `wanted`.
    pub fn put(
        &self,
        media: &MediaRef,
        blocks: &[Arc<Vec<u8>>],
        wanted: impl Fn() -> bool,
    ) -> Result<()> {
        let Some(path) = self.path(media) else {
            return Ok(());
        };
        let _changing = self.changing.lock().expect("no change panics");
        let bytes = blocks.iter().map(|block| block.len() as u64).sum();
        let free = self.free()?;
        if !wanted() || path.exists() || !self.make_room(bytes, free) {
            return Ok(());
        }
        std::fs::create_dir_all(path.parent().expect("a file is in its account's folder"))?;
        let unfinished = path.with_added_extension(UNFINISHED);
        let written = (|| {
            let mut file = File::create(&unfinished)?;
            for block in blocks {
                file.write_all(block)?;
            }
            file.sync_all()?;
            drop(file);
            std::fs::rename(&unfinished, &path)
        })();
        if written.is_err() {
            let _ = std::fs::remove_file(&unfinished);
        }
        written
    }

    /// How much of the device's storage is free. The system may have removed the folder meanwhile,
    /// as it does when the user clears the app's cache.
    fn free(&self) -> Result<u64> {
        std::fs::create_dir_all(&self.folder)?;
        fs4::available_space(&self.folder)
    }

    /// How much may be kept, leaving some of the device's storage free.
    fn limit(&self, total: u64, free: u64) -> u64 {
        self.limit
            .min((total + free).saturating_sub(RESERVED_BYTES))
    }

    /// Whether a file of this size would be kept.
    pub fn fits(&self, bytes: u64) -> bool {
        let total = self.files().iter().map(|kept| kept.bytes).sum();
        self.free()
            .is_ok_and(|free| bytes <= self.limit(total, free))
    }

    /// Removes what has not played for longest until `bytes` more fit. It tells whether they
    /// do.
    fn make_room(&self, bytes: u64, free: u64) -> bool {
        let mut files = self.files();
        let mut total: u64 = files.iter().map(|kept| kept.bytes).sum();
        let limit = self.limit(total, free);
        if bytes > limit {
            return false;
        }
        files.sort_by_key(|kept| kept.used);
        for kept in files {
            if total + bytes <= limit {
                break;
            }
            match std::fs::remove_file(&kept.file) {
                Ok(()) => total -= kept.bytes,
                Err(error) => eprintln!("could not remove {}: {error}", kept.file.display()),
            }
        }
        total + bytes <= limit
    }

    /// Removes the files of an account.
    pub fn forget(&self, account: &str) -> Result<()> {
        let _changing = self.changing.lock().expect("no change panics");
        match std::fs::remove_dir_all(self.folder.join(account)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(error),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn media(id: &str) -> MediaRef {
        MediaRef::new("a", "owner", &format!("/media/audio/{id}")).unwrap()
    }

    #[test]
    fn makes_room_by_removing_what_played_longest_ago() {
        let folder = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
        let cache = Cache::open(folder.clone(), 10).unwrap();
        let put = |id: &str, bytes: usize| {
            cache
                .put(&media(id), &[Arc::new(vec![0; bytes])], || true)
                .unwrap();
        };
        let kept = |id: &str| cache.path(&media(id)).unwrap().exists();
        for (age, id) in [(30, "one"), (20, "two")] {
            put(id, 4);
            let file = cache.get(&media(id)).unwrap();
            file.set_modified(SystemTime::now() - Duration::from_secs(age))
                .unwrap();
        }
        let playing = cache.get(&media("one")).unwrap();

        put("three", 4);
        assert!(kept("one") && !kept("two") && kept("three"));

        // What is larger than everything together removes nothing.
        put("four", 11);
        assert!(kept("one") && kept("three") && !kept("four"));

        // Nor is anything kept where the device's storage runs out.
        assert!(!cache.make_room(4, RESERVED_BYTES - 8));

        // A file that plays can go.
        cache.forget("a").unwrap();
        assert!(!kept("one"));
        assert_eq!(playing.metadata().unwrap().len(), 4);

        // So can the folder, when the user clears the cache.
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(cache.fits(4));
        std::fs::remove_dir_all(&folder).unwrap();
        put("one", 4);
        assert!(kept("one"));
        std::fs::remove_dir_all(folder).unwrap();
    }
}

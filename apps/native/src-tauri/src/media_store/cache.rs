//! Disk cache for played media files to avoid re-fetching them. Files are stored atomically
//! (complete or absent) with modification timestamps tracking last playback time for LRU eviction.

use std::{
    fs::File,
    io::{Result, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::SystemTime,
};

use crate::offline::{RESERVED_BYTES, file_name};

use super::MediaRef;

/// Temporary extension for files being written atomically.
const UNFINISHED: &str = "new";

pub struct Cache {
    folder: PathBuf,
    limit: u64,
    /// Serializes cache insertions, evictions, and account deletions.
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
            // Clean up temporary files left behind by a crashed process.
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

    /// Opens a cached file and updates its mtime for LRU tracking. The open handle remains readable
    /// even if the file is evicted concurrently.
    pub fn get(&self, media: &MediaRef) -> Option<File> {
        let path = self.path(media)?;
        let file = File::options().read(true).write(true).open(path).ok()?;
        let _ = file.set_modified(SystemTime::now());
        Some(file)
    }

    /// Persists a complete media file to the cache if space permits and `wanted` still returns `true`.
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

    /// Returns free disk space on the cache volume, recreating the cache directory if the OS cleared it.
    fn free(&self) -> Result<u64> {
        std::fs::create_dir_all(&self.folder)?;
        fs4::available_space(&self.folder)
    }

    /// Computes the effective cache byte limit while preserving `RESERVED_BYTES` of free disk space.
    fn limit(&self, total: u64, free: u64) -> u64 {
        self.limit
            .min((total + free).saturating_sub(RESERVED_BYTES))
    }

    /// Returns `true` if a file of `bytes` size can fit within the current cache limit.
    pub fn fits(&self, bytes: u64) -> bool {
        let total = self.files().iter().map(|kept| kept.bytes).sum();
        self.free()
            .is_ok_and(|free| bytes <= self.limit(total, free))
    }

    /// Evicts least-recently-used cached files until `bytes` fits; returns `true` if enough space is available.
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

    /// Deletes all cached files belonging to `account`.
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

        // A file larger than the total cache limit is not cached and evicts nothing.
        put("four", 11);
        assert!(kept("one") && kept("three") && !kept("four"));

        // Refuse caching when free disk space is below the reserved threshold.
        assert!(!cache.make_room(4, RESERVED_BYTES - 8));

        // An open playing file can still be unlinked while remaining readable.
        cache.forget("a").unwrap();
        assert!(!kept("one"));
        assert_eq!(playing.metadata().unwrap().len(), 4);

        // Recreate the cache directory if the user or OS clears it.
        std::fs::remove_dir_all(&folder).unwrap();
        assert!(cache.fits(4));
        std::fs::remove_dir_all(&folder).unwrap();
        put("one", 4);
        assert!(kept("one"));
        std::fs::remove_dir_all(folder).unwrap();
    }
}

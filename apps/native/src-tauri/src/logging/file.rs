use std::{
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

const NAME: &str = "streamist.log";
const PREVIOUS_NAME: &str = "streamist.previous.log";

/// Size at which the file becomes the previous one, which replaces the one before it.
const LIMIT: u64 = 1024 * 1024;

/// A log file that never takes more than about twice its limit on the disk.
pub(super) struct LogFile {
    path: PathBuf,
    previous: PathBuf,
    limit: u64,
    open: Mutex<Open>,
}

struct Open {
    file: File,
    size: u64,
}

impl LogFile {
    pub(super) fn open(folder: &Path) -> io::Result<Self> {
        Self::with_limit(folder, LIMIT)
    }

    fn with_limit(folder: &Path, limit: u64) -> io::Result<Self> {
        fs::create_dir_all(folder)?;
        let path = folder.join(NAME);
        let file = OpenOptions::new().create(true).append(true).open(&path)?;
        let size = file.metadata()?.len();
        Ok(Self {
            path,
            previous: folder.join(PREVIOUS_NAME),
            limit,
            open: Mutex::new(Open { file, size }),
        })
    }

    /// Appends `line` and a line break.
    pub(super) fn write(&self, line: &str) -> io::Result<()> {
        let line = format!("{line}\n");
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        if open.size > 0 && open.size + line.len() as u64 > self.limit {
            // If another program holds the file, start it over rather than let it grow.
            let _ = fs::rename(&self.path, &self.previous);
            open.file = File::create(&self.path)?;
            open.size = 0;
        }
        open.file.write_all(line.as_bytes())?;
        open.size += line.len() as u64;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let folder =
                std::env::temp_dir().join(format!("streamist-log-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            Self(folder)
        }

        fn read(&self, name: &str) -> String {
            fs::read_to_string(self.0.join(name)).unwrap()
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn goes_on_with_the_file_of_the_last_run() {
        let folder = Folder::new("append");
        LogFile::open(&folder.0).unwrap().write("one").unwrap();
        LogFile::open(&folder.0).unwrap().write("two").unwrap();
        assert_eq!(folder.read(NAME), "one\ntwo\n");
    }

    #[test]
    fn keeps_one_previous_file() {
        let folder = Folder::new("rotate");
        let log = LogFile::with_limit(&folder.0, 11).unwrap();
        for line in ["one", "two", "three", "four", "longer than the limit"] {
            log.write(line).unwrap();
        }
        assert_eq!(folder.read(PREVIOUS_NAME), "three\nfour\n");
        assert_eq!(folder.read(NAME), "longer than the limit\n");
    }
}

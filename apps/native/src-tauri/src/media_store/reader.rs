use std::{
    fs::File,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use super::{MediaError, fetch::Fetch};

/// Result of a `MediaReader::read_at` call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Read {
    /// Number of bytes read into the caller's buffer (may be less than buffer length).
    Bytes(usize),
    End,
    /// Timed out waiting for network data; the caller should retry.
    Waiting,
}

#[derive(Clone)]
pub(super) enum Data {
    /// Local file handle and its total byte size.
    File(Arc<File>, u64),
    Fetch(Arc<Fetch>),
}

struct Inner {
    data: Mutex<Option<Data>>,
    closed: AtomicBool,
}

/// Thread-safe random-access reader for a single media file.
#[derive(Clone)]
pub struct MediaReader(Arc<Inner>);

impl MediaReader {
    pub(super) fn new(data: Data) -> Self {
        Self(Arc::new(Inner {
            data: Mutex::new(Some(data)),
            closed: AtomicBool::new(false),
        }))
    }

    fn data(&self) -> Result<Data, MediaError> {
        let data = self.0.data.lock().expect("no holder panics");
        data.clone().ok_or(MediaError::Closed)
    }

    /// Returns the total file size, or `Ok(None)` if it is not yet known within `wait`.
    pub fn size(&self, wait: Duration) -> Result<Option<u64>, MediaError> {
        match self.data()? {
            Data::File(_, size) => Ok(Some(size)),
            Data::Fetch(fetch) => fetch.size(wait),
        }
    }

    /// Reads bytes starting at `offset`, waiting up to `wait` for data to become available.
    pub fn read_at(
        &self,
        offset: u64,
        buffer: &mut [u8],
        wait: Duration,
    ) -> Result<Read, MediaError> {
        match self.data()? {
            Data::File(_, size) if offset >= size => Ok(Read::End),
            Data::File(file, _) => match read_file(&file, offset, buffer) {
                Ok(length) => Ok(Read::Bytes(length)),
                Err(error) => {
                    log::warn!("could not read a media file: {error}");
                    Err(MediaError::Missing)
                }
            },
            Data::Fetch(fetch) => fetch.read_at(offset, buffer, wait, &self.0.closed),
        }
    }

    /// Cancels any blocked reads and rejects subsequent reads. Called explicitly because native
    /// players may retain stream handles long after advancing to another track.
    pub fn close(&self) {
        self.0.closed.store(true, Ordering::SeqCst);
        let data = self.0.data.lock().expect("no holder panics").take();
        if let Some(Data::Fetch(fetch)) = data {
            fetch.wake();
        }
    }
}

#[cfg(windows)]
fn read_file(file: &File, offset: u64, buffer: &mut [u8]) -> std::io::Result<usize> {
    std::os::windows::fs::FileExt::seek_read(file, buffer, offset)
}

#[cfg(unix)]
fn read_file(file: &File, offset: u64, buffer: &mut [u8]) -> std::io::Result<usize> {
    std::os::unix::fs::FileExt::read_at(file, buffer, offset)
}

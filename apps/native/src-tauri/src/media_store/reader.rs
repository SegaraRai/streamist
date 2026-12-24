use std::{
    fs::File,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use super::{MediaError, fetch::Fetch};

/// What a read brought.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Read {
    /// As many bytes, which may be fewer than there was room for.
    Bytes(usize),
    End,
    /// Nothing yet; the connection may be lost for now. Read again.
    Waiting,
}

#[derive(Clone)]
pub(super) enum Data {
    /// A file on this device, and its size.
    File(Arc<File>, u64),
    Fetch(Arc<Fetch>),
}

struct Inner {
    data: Mutex<Option<Data>>,
    closed: AtomicBool,
}

/// Reads one media file, from any thread.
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

    /// The size of the file, unless it does not become known within `wait`.
    pub fn size(&self, wait: Duration) -> Result<Option<u64>, MediaError> {
        match self.data()? {
            Data::File(_, size) => Ok(Some(size)),
            Data::Fetch(fetch) => fetch.size(wait),
        }
    }

    /// Reads from `offset` on, waiting up to `wait` for the first byte.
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
                    eprintln!("could not read a media file: {error}");
                    Err(MediaError::Missing)
                }
            },
            Data::Fetch(fetch) => fetch.read_at(offset, buffer, wait, &self.0.closed),
        }
    }

    /// Ends the reads that wait, and all later ones. A player may hold on to its stream for long
    /// after it went on to another track.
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

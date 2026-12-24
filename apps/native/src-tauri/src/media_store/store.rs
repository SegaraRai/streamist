use std::{
    collections::HashMap,
    fs::File,
    path::PathBuf,
    sync::{Arc, Mutex, Weak},
};

use crate::{auth::accounts::Accounts, offline::Offline};

use super::{
    MediaError, MediaReader, MediaRef,
    cache::Cache,
    fetch::Fetch,
    reader::Data,
    source::{Library, Source},
};

/// How much is kept of what played.
const CACHE_BYTES: u64 = if cfg!(target_os = "android") {
    500_000_000
} else {
    1_000_000_000
};

pub struct Inner<S> {
    source: Arc<S>,
    cache: Arc<Cache>,
    /// The files being fetched, by account and path. Their readers keep them.
    fetches: Mutex<HashMap<(String, String), Weak<Fetch>>>,
    /// Held by the fetch that uses the connection.
    turns: Arc<tokio::sync::Mutex<()>>,
}

/// The media files of every account, wherever they are.
pub struct MediaStore<S = Library>(Arc<Inner<S>>);

impl<S> Clone for MediaStore<S> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<S: Source> MediaStore<S> {
    pub(super) fn open_with(source: S, folder: PathBuf, limit: u64) -> std::io::Result<Self> {
        Ok(Self(Arc::new(Inner {
            source: Arc::new(source),
            cache: Arc::new(Cache::open(folder, limit)?),
            fetches: Mutex::default(),
            turns: Arc::default(),
        })))
    }

    /// Opens a file. It does not wait for the server: what is not on this device begins to
    /// arrive, and goes on doing so until the reader is closed.
    pub fn open(&self, media: MediaRef) -> MediaReader {
        let on_device = |file: File| {
            let size = file.metadata().ok()?.len();
            Some(MediaReader::new(Data::File(Arc::new(file), size)))
        };
        let saved = self.0.source.saved(&media);
        if let Some(reader) = saved
            .and_then(|path| File::open(path).ok())
            .and_then(on_device)
        {
            return reader;
        }
        let mut fetches = self.0.fetches.lock().expect("no holder panics");
        fetches.retain(|_, fetch| fetch.strong_count() > 0);
        let key = (media.account.clone(), media.path.clone());
        let Inner {
            source,
            cache,
            turns,
            ..
        } = &*self.0;
        if let Some(fetch) = fetches.get(&key).and_then(Weak::upgrade) {
            fetch.retry(source.clone(), cache.clone(), turns.clone(), media);
            return MediaReader::new(Data::Fetch(fetch));
        }
        if let Some(reader) = cache.get(&media).and_then(on_device) {
            return reader;
        }
        let fetch = Fetch::start(source.clone(), cache.clone(), turns.clone(), media);
        let fetch = Arc::new(fetch);
        fetches.insert(key, Arc::downgrade(&fetch));
        MediaReader::new(Data::Fetch(fetch))
    }

    /// Removes everything of an account that signed out.
    pub fn forget(&self, account: &str) -> std::io::Result<()> {
        let fetches: Vec<_> = {
            let fetches = self.0.fetches.lock().expect("no holder panics");
            let of_account = fetches.iter().filter(|((owner, _), _)| owner == account);
            of_account
                .filter_map(|(_, fetch)| fetch.upgrade())
                .collect()
        };
        for fetch in fetches {
            fetch.fail(MediaError::SignedOut);
        }
        self.0.cache.forget(account)
    }
}

/// Opens the media store of the app, which keeps files in `folder`.
pub fn start(folder: PathBuf, accounts: Accounts, offline: Offline) -> std::io::Result<MediaStore> {
    MediaStore::open_with(Library { accounts, offline }, folder, CACHE_BYTES)
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        path::Path,
        sync::atomic::{AtomicBool, Ordering},
        time::{Duration, Instant},
    };

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::{TcpListener, TcpStream},
    };

    use super::{
        super::{
            Read,
            fetch::{BLOCK, WHOLE},
        },
        *,
    };

    const LONG: Duration = Duration::from_secs(20);

    /// A server with one file, which can cut its answers short.
    struct Server {
        address: String,
        body: Arc<Vec<u8>>,
        saved: Mutex<Option<PathBuf>>,
        away: AtomicBool,
        gone: AtomicBool,
        /// Where each request began.
        requests: Mutex<Vec<u64>>,
        /// How many bytes the next answers bring before the connection is lost.
        cuts: Mutex<VecDeque<usize>>,
    }

    impl Server {
        async fn answer(self: Arc<Self>, mut stream: TcpStream) -> Option<()> {
            let mut request = Vec::new();
            while !request.ends_with(b"\r\n\r\n") {
                request.push(stream.read_u8().await.ok()?);
            }
            let request = String::from_utf8(request).ok()?;
            let from = request.split_once("range: bytes=")?.1.split_once('-')?.0;
            let from: usize = from.parse().ok()?;
            self.requests.lock().unwrap().push(from as u64);
            let size = self.body.len();
            let head = format!(
                "HTTP/1.1 206 Partial Content\r\nconnection: close\r\ncontent-length: {}\r\n\
                 content-range: bytes {from}-{}/{size}\r\n\r\n",
                size - from,
                size - 1,
            );
            stream.write_all(head.as_bytes()).await.ok()?;
            let cut = self.cuts.lock().unwrap().pop_front();
            let until = cut.map_or(size, |cut| from + cut);
            stream.write_all(&self.body[from..until]).await.ok()?;
            stream.shutdown().await.ok()
        }
    }

    impl Source for Arc<Server> {
        fn saved(&self, _: &MediaRef) -> Option<PathBuf> {
            self.saved.lock().unwrap().clone()
        }

        async fn fetch(&self, _: &MediaRef, from: u64) -> Result<reqwest::Response, MediaError> {
            if self.gone.load(Ordering::SeqCst) {
                return Err(MediaError::Missing);
            }
            if self.away.load(Ordering::SeqCst) {
                return Err(MediaError::Unreachable);
            }
            reqwest::Client::new()
                .get(&self.address)
                .header("range", format!("bytes={from}-"))
                .send()
                .await
                .map_err(|_| MediaError::Unreachable)
        }
    }

    struct Device {
        server: Arc<Server>,
        store: MediaStore<Arc<Server>>,
        folder: PathBuf,
    }

    impl Device {
        fn new(size: usize) -> Self {
            let listener = tauri::async_runtime::block_on(TcpListener::bind("127.0.0.1:0"));
            let listener = listener.unwrap();
            let server = Arc::new(Server {
                address: format!("http://{}", listener.local_addr().unwrap()),
                body: Arc::new((0..size).map(|index| (index / 7 % 251) as u8).collect()),
                saved: Mutex::default(),
                away: AtomicBool::new(false),
                gone: AtomicBool::new(false),
                requests: Mutex::default(),
                cuts: Mutex::default(),
            });
            let answering = Arc::downgrade(&server);
            tauri::async_runtime::spawn(async move {
                while let Ok((stream, _)) = listener.accept().await
                    && let Some(server) = answering.upgrade()
                {
                    tauri::async_runtime::spawn(server.answer(stream));
                }
            });
            let folder = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            let store = MediaStore::open_with(server.clone(), folder.clone(), CACHE_BYTES).unwrap();
            Self {
                server,
                store,
                folder,
            }
        }

        fn open(&self, id: &str) -> MediaReader {
            let path = format!("/media/audio/{id}");
            self.store.open(MediaRef::new("a", "owner", &path).unwrap())
        }

        /// Whether `length` bytes from `offset` on are those of the file.
        fn reads(&self, reader: &MediaReader, offset: usize, length: usize) -> bool {
            let mut bytes = vec![0; length];
            let mut read = 0;
            while read < length {
                match reader.read_at((offset + read) as u64, &mut bytes[read..], LONG) {
                    Ok(Read::Bytes(more)) => read += more,
                    other => panic!("read {other:?} at {}", offset + read),
                }
            }
            bytes == self.server.body[offset..offset + length]
        }

        fn requests(&self) -> Vec<u64> {
            self.server.requests.lock().unwrap().clone()
        }

        fn kept(&self, id: &str) -> PathBuf {
            self.folder.join(format!("a/{id}.media"))
        }
    }

    impl Drop for Device {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.folder);
        }
    }

    fn eventually(what: impl Fn() -> bool) {
        let since = Instant::now();
        while !what() {
            assert!(since.elapsed() < LONG, "it never happened");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn fetches_a_file_once_and_keeps_it() {
        let size = 5 * BLOCK as usize + 123;
        let device = Device::new(size);
        let reader = device.open("one");
        assert_eq!(reader.size(LONG), Ok(Some(size as u64)));
        // Another reader of the same file shares what arrives.
        let second = device.open("one");
        assert!(device.reads(&reader, 0, size));
        assert!(device.reads(&second, 1_000, size - 1_000));
        assert_eq!(reader.read_at(size as u64, &mut [0], LONG), Ok(Read::End));

        eventually(|| device.kept("one").exists());
        reader.close();
        second.close();
        device.server.away.store(true, Ordering::SeqCst);
        let again = device.open("one");
        assert_eq!(again.size(Duration::ZERO), Ok(Some(size as u64)));
        assert!(device.reads(&again, 0, size));
        assert_eq!(again.read_at(size as u64, &mut [0], LONG), Ok(Read::End));
        assert_eq!(device.requests(), [0]);
    }

    #[test]
    fn goes_on_where_the_connection_was_lost() {
        let size = 6 * BLOCK as usize;
        let device = Device::new(size);
        let cut = 2 * BLOCK as usize + 10;
        device.server.cuts.lock().unwrap().push_back(cut);
        let reader = device.open("one");
        assert!(device.reads(&reader, 0, 2 * BLOCK as usize));
        let gap = reader.read_at(2 * BLOCK, &mut [0], Duration::from_millis(50));
        assert_eq!(gap, Ok(Read::Waiting));
        assert!(device.reads(&reader, 0, size));
        assert_eq!(device.requests(), [0, 2 * BLOCK]);
    }

    #[test]
    fn fetches_first_what_is_read_after_a_jump() {
        let blocks = 100;
        let size = blocks * BLOCK as usize;
        let device = Device::new(size);
        // Only the beginning arrives, then the connection is lost for a second.
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let reader = device.open("one");
        assert!(device.reads(&reader, 0, 10));
        assert!(device.reads(&reader, 60 * BLOCK as usize + 5, 1_000));
        assert_eq!(device.requests()[..2], [0, 60 * BLOCK]);
        // What was left out follows.
        assert!(device.reads(&reader, 0, size));
        eventually(|| device.kept("one").exists());
        assert_eq!(
            std::fs::read(device.kept("one")).unwrap(),
            *device.server.body
        );
    }

    #[test]
    fn holds_only_a_part_of_a_large_file() {
        let size = WHOLE as usize + 20 * 1024 * 1024 + 1;
        let device = Device::new(size);
        let reader = device.open("large");
        assert!(device.reads(&reader, 0, size));
        // Back to what is no longer held.
        assert!(device.reads(&reader, 0, 1_000));
        // One that is only reserved rests while another plays, and starves none.
        let reserved = device.open("large");
        assert!(device.reads(&reserved, 10 * BLOCK as usize, 1_000));
        assert!(device.reads(&reader, size - 1_000, 1_000));
        assert!(device.requests().len() < 12, "{:?}", device.requests());
        assert!(!device.kept("large").exists());
    }

    #[test]
    fn closing_ends_a_read_that_waits() {
        let device = Device::new(4 * BLOCK as usize);
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let reader = device.open("one");
        assert!(device.reads(&reader, 0, 10));
        let waiting = {
            let reader = reader.clone();
            std::thread::spawn(move || reader.read_at(3 * BLOCK, &mut [0], LONG))
        };
        std::thread::sleep(Duration::from_millis(100));
        let since = Instant::now();
        reader.close();
        assert_eq!(waiting.join().unwrap(), Err(MediaError::Closed));
        assert!(since.elapsed() < Duration::from_millis(500));
        assert_eq!(reader.read_at(0, &mut [0], LONG), Err(MediaError::Closed));
        // Nobody reads it, so it is not fetched any further.
        std::thread::sleep(Duration::from_millis(1_500));
        assert_eq!(device.requests(), [0]);
    }

    #[test]
    fn gives_up_a_file_that_cannot_begin() {
        let device = Device::new(10);
        device.server.away.store(true, Ordering::SeqCst);
        let reader = device.open("one");
        let read = |reader: &MediaReader| reader.read_at(0, &mut [0], LONG);
        assert_eq!(read(&reader), Err(MediaError::Unreachable));
        // It is asked for anew once it is opened again, for the first reader as well.
        device.server.away.store(false, Ordering::SeqCst);
        let again = device.open("one");
        assert_eq!(read(&again), Ok(Read::Bytes(1)));
        again.close();
        assert_eq!(read(&reader), Ok(Read::Bytes(1)));
        assert_eq!(device.requests(), [0]);

        device.server.gone.store(true, Ordering::SeqCst);
        assert_eq!(read(&device.open("two")), Err(MediaError::Missing));
    }

    #[test]
    fn fetches_the_next_track_after_the_current_one() {
        let device = Device::new(3 * BLOCK as usize);
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let current = device.open("one");
        assert!(device.reads(&current, 0, 10));
        // The connection is lost, and the next track does not come before the rest.
        let next = device.open("two");
        assert!(device.reads(&next, 0, 10));
        assert_eq!(device.requests(), [0, BLOCK, 0]);
        assert!(device.reads(&current, 0, 3 * BLOCK as usize));
    }

    #[test]
    fn an_image_does_not_wait_for_a_track() {
        let device = Device::new(3 * BLOCK as usize);
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let track = device.open("one");
        assert!(device.reads(&track, 0, 10));
        let image = MediaRef::new("a", "owner", "/media/image/cover").unwrap();
        assert!(device.reads(&device.store.open(image), 0, 10));
        // The track had yet to try again.
        assert_eq!(device.requests(), [0, 0]);
    }

    #[test]
    fn a_track_that_is_skipped_makes_way() {
        let device = Device::new(3 * BLOCK as usize);
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let skipped = device.open("one");
        assert!(device.reads(&skipped, 0, 10));
        let next = device.open("two");
        skipped.close();
        assert!(device.reads(&next, 0, 3 * BLOCK as usize));
        assert_eq!(device.requests(), [0, 0]);
    }

    #[test]
    fn prefers_music_saved_on_the_device() {
        let device = Device::new(1_000);
        let saved = device.folder.join("saved");
        std::fs::write(&saved, &*device.server.body).unwrap();
        *device.server.saved.lock().unwrap() = Some(saved.clone());
        let reader = device.open("one");
        // It plays on when it is removed.
        std::fs::remove_file(&saved).unwrap();
        assert!(device.reads(&reader, 0, 1_000));
        assert!(device.requests().is_empty());
        assert!(device.reads(&device.open("one"), 0, 1_000));
        assert_eq!(device.requests(), [0]);
    }

    #[test]
    fn plays_without_room_to_keep_anything() {
        let device = Device::new(2 * BLOCK as usize);
        let folder = device.folder.join("full");
        let store = MediaStore::open_with(device.server.clone(), folder.clone(), 10).unwrap();
        let reader = store.open(MediaRef::new("a", "owner", "/media/audio/one").unwrap());
        assert!(device.reads(&reader, 0, 2 * BLOCK as usize));
        reader.close();
        std::thread::sleep(Duration::from_millis(100));
        assert!(is_empty(&folder));
    }

    #[test]
    fn signing_out_ends_and_removes_everything_of_the_account() {
        let device = Device::new(4 * BLOCK as usize);
        let kept = device.open("kept");
        assert!(device.reads(&kept, 0, 4 * BLOCK as usize));
        eventually(|| device.kept("kept").exists());
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let playing = device.open("one");
        assert!(device.reads(&playing, 0, 10));
        device.store.forget("a").unwrap();
        let rest = playing.read_at(3 * BLOCK, &mut [0], LONG);
        assert_eq!(rest, Err(MediaError::SignedOut));
        assert!(is_empty(&device.folder));
    }

    #[test]
    fn accepts_only_media_paths() {
        assert!(MediaRef::new("a", "owner", "/media/image/one").is_some());
        for path in [
            "/media/image/",
            "/media/audio/",
            "/media/audio/../one",
            "/media/audio/a/b",
            "/api/library",
        ] {
            assert_eq!(MediaRef::new("a", "owner", path), None, "{path}");
        }
    }

    fn is_empty(folder: &Path) -> bool {
        std::fs::read_dir(folder).unwrap().next().is_none()
    }
}

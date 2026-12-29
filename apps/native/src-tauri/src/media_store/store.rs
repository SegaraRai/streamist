use std::{
    collections::HashMap,
    fs::File,
    path::Path,
    sync::{Arc, Mutex, Weak},
};

use tauri::async_runtime::JoinHandle;

use crate::{auth::accounts::Accounts, offline::Offline};

use super::{
    MediaError, MediaReader, MediaRef,
    cache::Cache,
    fetch::{Fetch, Purpose, Turns, WHOLE},
    images::{Image, Images},
    reader::Data,
    source::{Library, Source},
};

/// Maximum disk cache size for played media files.
const CACHE_BYTES: u64 = if cfg!(target_os = "android") {
    500_000_000
} else {
    1_000_000_000
};

/// Maximum disk cache size for images, kept separate so images do not evict cached audio.
const IMAGE_CACHE_BYTES: u64 = CACHE_BYTES / 2;

pub struct Inner<S> {
    source: Arc<S>,
    cache: Arc<Cache>,
    images: Images,
    /// In-flight fetches keyed by `(account, path)`, kept alive by active readers.
    fetches: Mutex<HashMap<(String, String), Weak<Fetch>>>,
    turns: Arc<Turns>,
    ahead: Mutex<Ahead>,
}

/// Background prefetch queue state.
#[derive(Default)]
struct Ahead {
    task: Option<JoinHandle<()>>,
    under_way: Arc<Mutex<UnderWay>>,
}

/// Media item currently being prefetched.
type UnderWay = Option<(MediaRef, Arc<Fetch>)>;

/// Manages cached, offline, and streaming media access across all accounts.
pub struct MediaStore<S = Library>(Arc<Inner<S>>);

impl<S> Clone for MediaStore<S> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<S: Source> MediaStore<S> {
    pub(super) fn open_with(source: S, cache: Cache, images: Images) -> Self {
        Self(Arc::new(Inner {
            source: Arc::new(source),
            cache: Arc::new(cache),
            images,
            fetches: Mutex::default(),
            turns: Arc::default(),
            ahead: Mutex::default(),
        }))
    }

    /// Returns the full image from the disk cache or server without checking offline storage.
    pub async fn image(&self, media: &MediaRef) -> Result<Image, MediaError> {
        self.0.images.get(&*self.0.source, media).await
    }

    /// Opens a reader for `media` without blocking on the server; remote files stream on demand
    /// until the reader is closed.
    pub fn open(&self, media: MediaRef) -> MediaReader {
        MediaReader::new(self.find(media, Purpose::Player))
    }

    /// Resolves `media` from offline storage, an active fetch, the disk cache, or a new fetch.
    fn find(&self, media: MediaRef, purpose: Purpose) -> Data {
        let on_device = |file: File| {
            let size = file.metadata().ok()?.len();
            Some(Data::File(Arc::new(file), size))
        };
        let saved = self.0.source.saved(&media);
        if let Some(file) = saved
            .and_then(|path| File::open(path).ok())
            .and_then(on_device)
        {
            return file;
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
            fetch.join(source.clone(), cache.clone(), turns.clone(), media, purpose);
            return Data::Fetch(fetch);
        }
        if let Some(file) = cache.get(&media).and_then(on_device) {
            return file;
        }
        let fetch = Fetch::start(source.clone(), cache.clone(), turns.clone(), media, purpose);
        let fetch = Arc::new(fetch);
        fetches.insert(key, Arc::downgrade(&fetch));
        Data::Fetch(fetch)
    }

    /// Sequentially prefetches `files` (with known byte sizes) into the disk cache while the player
    /// is not using the network, replacing any previous prefetch list.
    pub fn prefetch(&self, files: Vec<(MediaRef, u64)>) {
        let mut ahead = self.0.ahead.lock().expect("no holder panics");
        if let Some(task) = ahead.task.take() {
            task.abort();
        }
        // Retain an in-flight prefetch if it is still present in the new list.
        let wanted = |(media, _): &(MediaRef, Arc<Fetch>)| files.iter().any(|(it, _)| it == media);
        let earlier = std::mem::take(&mut ahead.under_way);
        let earlier = earlier.lock().expect("no holder panics").take();
        let mut earlier = earlier.filter(wanted);
        if files.is_empty() {
            return;
        }
        let store = Arc::downgrade(&self.0);
        let under_way = ahead.under_way.clone();
        let set = move |fetch| *under_way.lock().expect("no holder panics") = fetch;
        set(earlier.clone());
        ahead.task = Some(tauri::async_runtime::spawn(async move {
            for (media, bytes) in files {
                let Some(store) = store.upgrade().map(Self) else {
                    return;
                };
                // Skip files that exceed the whole-file threshold or do not fit in the cache.
                if bytes > WHOLE || !store.0.cache.fits(bytes) {
                    continue;
                }
                let found = store.find(media.clone(), Purpose::Later);
                drop(store);
                earlier.take_if(|(it, _)| *it == media);
                if let Data::Fetch(fetch) = found {
                    set(Some((media, fetch.clone())));
                    fetch.finished().await;
                }
            }
            set(None);
        }));
    }

    /// Aborts active fetches and deletes cached files for a signed-out `account`.
    pub fn forget(&self, account: &str) -> std::io::Result<()> {
        self.prefetch(Vec::new());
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
        self.0.cache.forget(account)?;
        self.0.images.forget(account)
    }
}

/// Initializes the application's `MediaStore`, caching files under `folder`.
pub fn start(folder: &Path, accounts: Accounts, offline: Offline) -> std::io::Result<MediaStore> {
    Ok(MediaStore::open_with(
        Library { accounts, offline },
        Cache::open(folder.join("media"), CACHE_BYTES)?,
        Images::open(folder.join("images"), IMAGE_CACHE_BYTES)?,
    ))
}

#[cfg(test)]
mod tests {
    use std::{
        collections::VecDeque,
        path::PathBuf,
        sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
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

    /// Mock HTTP media server supporting simulated disconnects and throttled block delivery.
    struct Server {
        address: String,
        body: Arc<Vec<u8>>,
        content_type: Mutex<&'static str>,
        saved: Mutex<Option<PathBuf>>,
        away: AtomicBool,
        gone: AtomicBool,
        /// Recorded starting byte offset of each HTTP range request.
        requests: Mutex<Vec<u64>>,
        /// Byte limits after which subsequent responses close early to simulate disconnects.
        cuts: Mutex<VecDeque<usize>>,
        /// Per-block artificial delay (ms) and total bytes sent.
        pace: AtomicU64,
        sent: AtomicUsize,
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
                 content-type: {}\r\ncontent-range: bytes {from}-{}/{size}\r\n\r\n",
                size - from,
                self.content_type.lock().unwrap(),
                size - 1,
            );
            stream.write_all(head.as_bytes()).await.ok()?;
            let cut = self.cuts.lock().unwrap().pop_front();
            let until = cut.map_or(size, |cut| from + cut);
            for block in self.body[from..until].chunks(BLOCK as usize) {
                let pace = Duration::from_millis(self.pace.load(Ordering::SeqCst));
                if !pace.is_zero() {
                    tokio::time::sleep(pace).await;
                }
                stream.write_all(block).await.ok()?;
                self.sent.fetch_add(block.len(), Ordering::SeqCst);
            }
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

    /// Opens a store with audio cached in `folder` and images in a sibling directory.
    fn open(server: &Arc<Server>, folder: &Path, limit: u64) -> MediaStore<Arc<Server>> {
        MediaStore::open_with(
            server.clone(),
            Cache::open(folder.to_owned(), limit).unwrap(),
            Images::open(images(folder), limit).unwrap(),
        )
    }

    fn images(folder: &Path) -> PathBuf {
        folder.with_extension("images")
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
                content_type: Mutex::new("image/png"),
                saved: Mutex::default(),
                away: AtomicBool::new(false),
                gone: AtomicBool::new(false),
                requests: Mutex::default(),
                cuts: Mutex::default(),
                pace: AtomicU64::new(0),
                sent: AtomicUsize::new(0),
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
            let store = open(&server, &folder, CACHE_BYTES);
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

        /// Returns `true` if `length` bytes read from `offset` match the server's payload.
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

        fn prefetch(&self, ids: &[&str]) {
            let file = |id: &&str| {
                let media = MediaRef::new("a", "owner", &format!("/media/audio/{id}"));
                (media.unwrap(), self.server.body.len() as u64)
            };
            self.store.prefetch(ids.iter().map(file).collect());
        }

        fn requests(&self) -> Vec<u64> {
            self.server.requests.lock().unwrap().clone()
        }

        fn image(&self, path: &str) -> Result<Image, MediaError> {
            let media = MediaRef::image("a", "owner", path).unwrap();
            tauri::async_runtime::block_on(self.store.image(&media))
        }

        fn kept_image(&self, name: &str) -> PathBuf {
            images(&self.folder).join("a").join(name)
        }

        fn kept(&self, id: &str) -> PathBuf {
            self.folder.join(format!("a/{id}.media"))
        }
    }

    impl Drop for Device {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.folder);
            let _ = std::fs::remove_dir_all(images(&self.folder));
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
        // A second reader of the same file shares the in-flight fetch.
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
    fn plays_before_the_whole_file_has_arrived() {
        let blocks = 40;
        let device = Device::new(blocks * BLOCK as usize);
        device.server.pace.store(25, Ordering::SeqCst);
        let reader = device.open("one");
        // Initial 256 KiB read matching what Windows MediaPlayer reads before playback starts.
        assert!(device.reads(&reader, 0, 256 * 1024));
        let sent = device.server.sent.load(Ordering::SeqCst);
        assert!(sent < blocks / 2 * BLOCK as usize, "{sent} bytes were sent");
        assert!(!device.kept("one").exists());
        // Remaining blocks stream over the same HTTP connection.
        assert!(device.reads(&reader, 0, blocks * BLOCK as usize));
        assert_eq!(device.requests(), [0]);
    }

    #[test]
    fn prefetches_files_to_keep_them() {
        let device = Device::new(3 * BLOCK as usize);
        device.prefetch(&["one", "two"]);
        eventually(|| device.kept("one").exists() && device.kept("two").exists());
        assert_eq!(device.requests(), [0, 0]);
        // Files are already cached and no fetch handle is retained.
        device.prefetch(&["two", "one"]);
        device.server.away.store(true, Ordering::SeqCst);
        assert!(device.reads(&device.open("one"), 0, 3 * BLOCK as usize));
        eventually(|| {
            let ahead = device.store.0.ahead.lock().unwrap();
            ahead.under_way.lock().unwrap().is_none()
        });
        assert_eq!(device.requests(), [0, 0]);
    }

    #[test]
    fn prefetching_gives_way_to_the_player() {
        let blocks = 10;
        let device = Device::new(blocks * BLOCK as usize);
        device.server.pace.store(20, Ordering::SeqCst);
        device.prefetch(&["later"]);
        eventually(|| device.server.sent.load(Ordering::SeqCst) > 2 * BLOCK as usize);
        let playing = device.open("now");
        assert!(device.reads(&playing, 0, blocks * BLOCK as usize));
        assert!(!device.kept("later").exists());
        // Prefetch resumes from the interrupted offset once the player finishes.
        eventually(|| device.kept("later").exists());
        let requests = device.requests();
        assert_eq!(requests[..2], [0, 0]);
        assert!(
            requests.len() == 3 && requests[2] >= 2 * BLOCK,
            "{requests:?}"
        );
    }

    #[test]
    fn a_track_that_was_being_prefetched_plays_at_once() {
        let blocks = 20;
        let device = Device::new(blocks * BLOCK as usize);
        device.server.pace.store(20, Ordering::SeqCst);
        device.prefetch(&["one", "two"]);
        eventually(|| device.server.sent.load(Ordering::SeqCst) > 3 * BLOCK as usize);
        let reader = device.open("one");
        assert!(device.reads(&reader, 0, 2 * BLOCK as usize));
        assert!(device.reads(&reader, 0, blocks * BLOCK as usize));
        let requests = device.requests();
        // Already-prefetched blocks are not re-requested.
        assert!(requests[1] >= 2 * BLOCK, "{requests:?}");
    }

    #[test]
    fn prefetches_only_what_is_still_wanted() {
        let device = Device::new(10 * BLOCK as usize);
        device.server.pace.store(20, Ordering::SeqCst);
        device.prefetch(&["one", "two", "three"]);
        eventually(|| device.server.sent.load(Ordering::SeqCst) > 3 * BLOCK as usize);
        // Queue changed: the in-flight item moved later in the list and keeps its downloaded blocks.
        device.prefetch(&["four", "one"]);
        eventually(|| device.kept("one").exists() && device.kept("four").exists());
        assert_eq!(device.requests(), [0, 0]);
        device.prefetch(&["five"]);
        eventually(|| device.requests().len() == 3);
        device.prefetch(&[]);
        std::thread::sleep(Duration::from_millis(300));
        assert!(!device.kept("two").exists() && !device.kept("five").exists());
        assert_eq!(device.requests().len(), 3);
    }

    #[test]
    fn prefetches_nothing_that_cannot_be_kept() {
        let device = Device::new(2 * BLOCK as usize);
        let folder = device.folder.join("full");
        let store = open(&device.server, &folder, 10);
        let media = MediaRef::new("a", "owner", "/media/audio/one").unwrap();
        store.prefetch(vec![(media.clone(), 2 * BLOCK)]);
        device.store.prefetch(vec![(media, WHOLE + 1)]);
        std::thread::sleep(Duration::from_millis(200));
        assert!(device.requests().is_empty());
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
        // First block arrives, then the connection drops before the seek target.
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let reader = device.open("one");
        assert!(device.reads(&reader, 0, 10));
        assert!(device.reads(&reader, 60 * BLOCK as usize + 5, 1_000));
        assert_eq!(device.requests()[..2], [0, 60 * BLOCK]);
        // Skipped earlier blocks are fetched afterwards so the whole file can be cached.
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
        // Seek back to an evicted block.
        assert!(device.reads(&reader, 0, 1_000));
        // A second reader (e.g. a reserved track) stays idle without starving the active reader.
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
        // With no active readers, no further retry requests are issued.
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
        // Re-opening retries the failed fetch and unblocks the original reader as well.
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
        // Even after a disconnect, the current track finishes before the next track begins fetching.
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
        // Track retry has not fired yet, while the image fetched immediately.
        assert_eq!(device.requests(), [0, 0]);
    }

    #[test]
    fn isolates_image_cache_from_audio_cache() {
        let device = Device::new(2 * BLOCK as usize);
        for (path, name) in [
            ("/media/image/one", "one.image"),
            ("/media/source/one", "one.source"),
        ] {
            let image = device.image(path).unwrap();
            assert_eq!(image.content_type, "image/png");
            assert_eq!(image.bytes, *device.server.body);
            eventually(|| device.kept_image(name).exists());
        }
        device.server.away.store(true, Ordering::SeqCst);
        let image = device.image("/media/source/one").unwrap();
        assert_eq!(image.content_type, "image/png");
        assert_eq!(image.bytes, *device.server.body);
        assert_eq!(device.requests(), [0, 0]);
        assert!(is_empty(&device.folder));

        device.store.forget("a").unwrap();
        assert!(is_empty(&images(&device.folder)));
        let gone = device.image("/media/image/one");
        assert_eq!(gone, Err(MediaError::Unreachable));
    }

    #[test]
    fn deduplicates_concurrent_image_requests() {
        let device = Device::new(2 * BLOCK as usize);
        device.server.pace.store(50, Ordering::SeqCst);
        let media = MediaRef::image("a", "owner", "/media/source/one").unwrap();
        let (first, second) = tauri::async_runtime::block_on(async {
            tokio::join!(device.store.image(&media), device.store.image(&media))
        });
        assert_eq!(first, second);
        assert_eq!(device.requests(), [0]);
    }

    #[test]
    fn does_not_cache_partial_images_or_non_image_responses() {
        let device = Device::new(2 * BLOCK as usize);
        device.server.cuts.lock().unwrap().push_back(BLOCK as usize);
        let cut = device.image("/media/image/one");
        assert_eq!(cut, Err(MediaError::Unreachable));
        *device.server.content_type.lock().unwrap() = "text/html";
        for _ in 0..2 {
            assert_eq!(
                device.image("/media/image/one").unwrap().content_type,
                "text/html"
            );
        }
        assert_eq!(device.requests(), [0, 0, 0]);
        assert!(is_empty(&images(&device.folder)));
    }

    #[test]
    fn does_not_cache_image_fetched_during_sign_out() {
        let device = Device::new(2 * BLOCK as usize);
        device.server.pace.store(100, Ordering::SeqCst);
        let store = device.store.clone();
        let media = MediaRef::image("a", "owner", "/media/image/one").unwrap();
        let loading = tauri::async_runtime::spawn(async move { store.image(&media).await });
        eventually(|| !device.requests().is_empty());
        device.store.forget("a").unwrap();
        assert!(tauri::async_runtime::block_on(loading).unwrap().is_ok());
        std::thread::sleep(Duration::from_millis(100));
        assert!(is_empty(&images(&device.folder)));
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
        // Open handle remains readable even after the saved file is unlinked.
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
        let store = open(&device.server, &folder, 10);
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
        assert!(MediaRef::image("a", "owner", "/media/image/cover_01-test").is_some());
        assert!(MediaRef::image("a", "owner", "/media/source/scan_01-test").is_some());
        for path in [
            "/media/audio/track",
            "/media/image/",
            "/media/image/../secret",
            "/media/image/cover/variant",
            "/media/source/../secret",
            // Encoded paths are rejected, not repaired.
            "/%2Fmedia%2Fimage%2Fcover",
            "/media%2Fimage%2Fcover",
            "/%252Fmedia%252Fimage%252Fcover",
        ] {
            assert_eq!(MediaRef::image("a", "owner", path), None, "{path}");
        }
    }

    fn is_empty(folder: &Path) -> bool {
        std::fs::read_dir(folder).unwrap().next().is_none()
    }
}

//! Streams media files from the server in blocks on demand while active readers exist.

use std::{
    collections::BTreeMap,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use tauri::async_runtime::JoinHandle;
use tokio::{
    sync::{Mutex as AsyncMutex, MutexGuard as AsyncMutexGuard, Notify, watch},
    time::timeout,
};

use super::{MediaError, MediaRef, Read, cache::Cache, source::Source};

/// Block size for streaming and caching; readers unblock once the requested block arrives.
pub const BLOCK: u64 = 64 * 1024;

/// Maximum file size fetched completely and cached on disk. Larger files use a sliding in-memory window.
pub const WHOLE: u64 = 32 * 1024 * 1024;

/// Read-ahead distance in blocks for large files; resumes fetching once half of the window is consumed.
const AHEAD: u64 = 16 * 1024 * 1024 / BLOCK;

/// Maximum number of blocks retained in memory for large files, including read-ahead blocks.
const HELD: usize = 24 * 1024 * 1024 / BLOCK as usize;

/// Maximum block gap to wait for on the active stream instead of issuing a new range request.
const NEAR: u64 = 16;

/// Idle timeout before a stalled HTTP stream is treated as disconnected.
pub const STALL_TIMEOUT: Duration = Duration::from_secs(20);

/// Exponential backoff delays (in seconds) before retrying a lost connection.
const RETRY_DELAYS: [u64; 5] = [1, 2, 5, 10, 30];

/// Maximum retry delay (in seconds) while a reader is actively blocked waiting for data.
const RETRY_DELAY_WAITING: u64 = 3;

/// Priority class for a media fetch.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    Player,
    /// Background prefetch; yields bandwidth to active player fetches.
    Later,
}

/// Coordinates network bandwidth across fetches: player audio streams serialize so the current track
/// is not starved by the next track, and background prefetches wait until no player fetch is active.
#[derive(Default)]
pub struct Turns {
    player: AsyncMutex<()>,
    /// Count of active player fetches waiting on or using the connection.
    needed: watch::Sender<usize>,
}

struct Turn<'a> {
    _player: AsyncMutexGuard<'a, ()>,
    _needed: Needed<'a>,
}

struct Needed<'a>(&'a Turns);

impl Drop for Needed<'_> {
    fn drop(&mut self) {
        self.0.needed.send_modify(|needed| *needed -= 1);
    }
}

impl Turns {
    async fn take(&self) -> Turn<'_> {
        self.needed.send_modify(|needed| *needed += 1);
        let needed = Needed(self);
        Turn {
            _player: self.player.lock().await,
            _needed: needed,
        }
    }

    /// Waits until player fetches are active (`needed == true`) or all idle (`needed == false`).
    async fn until(&self, needed: bool) {
        let mut changes = self.needed.subscribe();
        // `self` owns the sender, so the watch channel cannot close here.
        let _ = changes.wait_for(|count| (*count > 0) == needed).await;
    }
}

#[derive(Default)]
struct State {
    size: Option<u64>,
    blocks: BTreeMap<u64, Arc<Vec<u8>>>,
    /// Most recently read block index.
    at: u64,
    /// Block indices that readers are currently blocked waiting for.
    waiting: Vec<u64>,
    error: Option<MediaError>,
}

impl State {
    /// Selects the next missing block to fetch, or `None` if caught up. When `resting` is `true`,
    /// uses a smaller threshold (`AHEAD / 2`) before resuming read-ahead.
    fn next(&self, resting: bool) -> Option<u64> {
        let missing = |block: &u64| !self.blocks.contains_key(block);
        let Some(size) = self.size else {
            return Some(0);
        };
        let count = size.div_ceil(BLOCK);
        let waiting = self.waiting.iter().rev().copied();
        if let Some(block) = waiting.filter(|block| *block < count).find(missing) {
            return Some(block);
        }
        if size <= WHOLE {
            return (self.at..count).chain(0..self.at).find(missing);
        }
        let ahead = if resting { AHEAD / 2 } else { AHEAD };
        (self.at..count.min(self.at + ahead)).find(missing)
    }

    fn put(&mut self, block: u64, bytes: Vec<u8>) {
        self.blocks.insert(block, Arc::new(bytes));
        if self.size.is_some_and(|size| size > WHOLE) && self.blocks.len() > HELD {
            let blocks = self.blocks.keys().copied();
            let farthest = blocks
                .filter(|block| !self.waiting.contains(block))
                .max_by_key(|block| block.abs_diff(self.at));
            if let Some(block) = farthest {
                self.blocks.remove(&block);
            }
        }
    }
}

#[derive(Default)]
struct Shared {
    state: Mutex<State>,
    /// Notified when a block arrives, size is learned, or the fetch fails/closes.
    changed: Condvar,
    /// Notified when a reader advances or blocks on a missing block.
    wanted: Notify,
    /// Signals `true` once the file is cached on disk or permanently fails.
    finished: watch::Sender<bool>,
}

impl Shared {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().expect("no holder panics")
    }

    fn fail(&self, error: MediaError) {
        self.state().error = Some(error);
        self.changed.notify_all();
        self.finished.send_replace(true);
    }

    /// Streams blocks from the server starting at block `from` while consecutive blocks remain needed.
    async fn receive(
        &self,
        source: &impl Source,
        media: &MediaRef,
        from: u64,
        failures: &mut usize,
    ) -> Result<(), MediaError> {
        let lost = |_| MediaError::Unreachable;
        let start = from * BLOCK;
        let mut response = timeout(STALL_TIMEOUT, source.fetch(media, start))
            .await
            .map_err(lost)??;
        let size = total(&response, start).ok_or(MediaError::Missing)?;
        {
            let mut state = self.state();
            if *state.size.get_or_insert(size) != size {
                return Err(MediaError::Missing);
            }
        }
        self.changed.notify_all();
        let mut block = from;
        let mut bytes = Vec::new();
        while let Some(chunk) = timeout(STALL_TIMEOUT, response.chunk())
            .await
            .map_err(lost)?
            .map_err(|_| MediaError::Unreachable)?
        {
            let mut chunk = &chunk[..];
            while !chunk.is_empty() {
                let length = size.saturating_sub(block * BLOCK).min(BLOCK) as usize;
                let (taken, rest) = chunk.split_at(chunk.len().min(length - bytes.len()));
                bytes.extend_from_slice(taken);
                chunk = rest;
                if bytes.len() < length {
                    continue;
                }
                let next = {
                    let mut state = self.state();
                    state.put(block, std::mem::take(&mut bytes));
                    state.next(false)
                };
                self.changed.notify_all();
                *failures = 0;
                block += 1;
                if !next.is_some_and(|next| (block..block + NEAR).contains(&next)) {
                    return Ok(());
                }
            }
        }
        Err(MediaError::Unreachable)
    }

    /// Fetch loop that downloads needed blocks until the file is complete (for `<= WHOLE`) or fails permanently.
    async fn run(
        &self,
        source: &impl Source,
        media: &MediaRef,
        turns: &Turns,
        purpose: Purpose,
    ) -> Result<Vec<Arc<Vec<u8>>>, MediaError> {
        let mut turn = None;
        let mut failures = 0;
        loop {
            let next = {
                let state = self.state();
                let next = state.next(turn.is_none());
                if next.is_none() && state.size.is_some_and(|size| size <= WHOLE) {
                    return Ok(state.blocks.values().cloned().collect());
                }
                next
            };
            let Some(next) = next else {
                turn = None;
                self.wanted.notified().await;
                continue;
            };
            // Images are small and bypass the audio turn lock.
            let waits = purpose == Purpose::Player && media.path.starts_with("/media/audio/");
            if waits && turn.is_none() {
                turn = Some(turns.take().await);
                continue;
            }
            let receive = self.receive(source, media, next, &mut failures);
            let received = if purpose == Purpose::Later {
                turns.until(false).await;
                tokio::select! {
                    received = receive => received,
                    () = turns.until(true) => continue,
                }
            } else {
                receive.await
            };
            match received {
                Ok(()) => {}
                // Retry transient network errors if playback already started; if no blocks arrived
                // yet, fail fast so the player can fall back to another (possibly offline) track.
                Err(MediaError::Unreachable) if !self.state().blocks.is_empty() => {
                    let mut delay = RETRY_DELAYS[failures.min(RETRY_DELAYS.len() - 1)];
                    if !self.state().waiting.is_empty() {
                        delay = delay.min(RETRY_DELAY_WAITING);
                    }
                    failures += 1;
                    tokio::time::sleep(Duration::from_secs(delay)).await;
                }
                Err(error) => return Err(error),
            }
        }
    }
}

/// Extracts total file size from `Content-Range` (or `Content-Length` when `start == 0`).
fn total(response: &reqwest::Response, start: u64) -> Option<u64> {
    let Some(range) = response.headers().get(reqwest::header::CONTENT_RANGE) else {
        return response.content_length().filter(|_| start == 0);
    };
    let (range, size) = range
        .to_str()
        .ok()?
        .strip_prefix("bytes ")?
        .split_once('/')?;
    let (first, _) = range.split_once('-')?;
    (first.parse() == Ok(start)).then(|| size.parse().ok())?
}

fn spawn<S: Source>(
    shared: Arc<Shared>,
    source: Arc<S>,
    cache: Arc<Cache>,
    turns: Arc<Turns>,
    media: MediaRef,
    purpose: Purpose,
) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        match shared.run(&*source, &media, &turns, purpose).await {
            Ok(blocks) => {
                tauri::async_runtime::spawn_blocking(move || {
                    let wanted = || shared.state().error.is_none();
                    if let Err(error) = cache.put(&media, &blocks, wanted) {
                        log::warn!("could not keep a media file: {error}");
                    }
                    shared.finished.send_replace(true);
                });
            }
            Err(error) => {
                shared.fail(error);
            }
        }
    })
}

/// Active network fetch for a single media file; aborted automatically when dropped by its last reader.
pub struct Fetch {
    shared: Arc<Shared>,
    task: Mutex<(JoinHandle<()>, Purpose)>,
}

impl Drop for Fetch {
    fn drop(&mut self) {
        self.stop();
    }
}

impl Fetch {
    pub fn start<S: Source>(
        source: Arc<S>,
        cache: Arc<Cache>,
        turns: Arc<Turns>,
        media: MediaRef,
        purpose: Purpose,
    ) -> Self {
        let shared = Arc::<Shared>::default();
        let task = spawn(shared.clone(), source, cache, turns, media, purpose);
        Self {
            shared,
            task: Mutex::new((task, purpose)),
        }
    }

    /// Attaches an additional caller with `purpose`, promoting a background prefetch to player
    /// priority or restarting a previously failed fetch for all readers.
    pub fn join<S: Source>(
        &self,
        source: Arc<S>,
        cache: Arc<Cache>,
        turns: Arc<Turns>,
        media: MediaRef,
        purpose: Purpose,
    ) {
        let mut task = self.task.lock().expect("no holder panics");
        let failed = self.shared.state().error.take().is_some();
        let hurry = purpose == Purpose::Player && task.1 == Purpose::Later;
        if failed || hurry && !*self.shared.finished.borrow() {
            task.0.abort();
            self.shared.finished.send_replace(false);
            let purpose = if hurry { purpose } else { task.1 };
            let shared = self.shared.clone();
            *task = (spawn(shared, source, cache, turns, media, purpose), purpose);
        }
    }

    /// Waits until the fetch finishes caching on disk or fails.
    pub async fn finished(&self) {
        let mut changes = self.shared.finished.subscribe();
        let _ = changes.wait_for(|finished| *finished).await;
    }

    fn stop(&self) {
        self.task.lock().expect("no holder panics").0.abort();
    }

    /// Aborts the fetch and reports `error` to all readers without caching partial data.
    pub fn fail(&self, error: MediaError) {
        self.stop();
        self.shared.fail(error);
    }

    /// Wakes blocked readers so they can observe that their handle was closed.
    pub fn wake(&self) {
        // Acquire the state lock so no reader misses the notification between checking `closed` and waiting.
        let _state = self.shared.state();
        self.shared.changed.notify_all();
    }

    pub fn size(&self, wait: Duration) -> Result<Option<u64>, MediaError> {
        let unknown = |state: &mut State| state.size.is_none() && state.error.is_none();
        let (state, _) = self
            .shared
            .changed
            .wait_timeout_while(self.shared.state(), wait, unknown)
            .expect("no holder panics");
        match (state.size, state.error) {
            (None, Some(error)) => Err(error),
            (size, _) => Ok(size),
        }
    }

    pub fn read_at(
        &self,
        offset: u64,
        buffer: &mut [u8],
        wait: Duration,
        closed: &AtomicBool,
    ) -> Result<Read, MediaError> {
        let until = Instant::now() + wait;
        let block = offset / BLOCK;
        let mut state = self.shared.state();
        loop {
            if closed.load(Ordering::SeqCst) {
                return Err(MediaError::Closed);
            }
            if state.size.is_some_and(|size| offset >= size) {
                return Ok(Read::End);
            }
            if state.at != block {
                state.at = block;
                self.shared.wanted.notify_one();
            }
            if let Some(bytes) = state.blocks.get(&block) {
                let bytes = &bytes[(offset % BLOCK) as usize..];
                let length = bytes.len().min(buffer.len());
                buffer[..length].copy_from_slice(&bytes[..length]);
                return Ok(Read::Bytes(length));
            }
            if let Some(error) = state.error {
                return Err(error);
            }
            let left = until.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(Read::Waiting);
            }
            state.waiting.push(block);
            self.shared.wanted.notify_one();
            (state, _) = self
                .shared
                .changed
                .wait_timeout(state, left)
                .expect("no holder panics");
            let waited = state.waiting.iter().position(|waiting| *waiting == block);
            state
                .waiting
                .swap_remove(waited.expect("only the read itself removes it"));
        }
    }
}

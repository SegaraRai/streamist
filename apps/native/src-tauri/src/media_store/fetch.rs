//! Fetches a file from the server for as long as someone reads it.

use std::{
    collections::BTreeMap,
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use tauri::async_runtime::JoinHandle;
use tokio::{sync::Notify, time::timeout};

use super::{MediaError, MediaRef, Read, cache::Cache, source::Source};

/// Bytes can be read once the block they are in has arrived.
pub const BLOCK: u64 = 64 * 1024;

/// A file up to this size is fetched whole and then kept. Of a larger one, only what is near the
/// reader is held.
pub const WHOLE: u64 = 32 * 1024 * 1024;

/// How far ahead of the reader a larger file is fetched, in blocks. Once there, it goes on when
/// half of it has been read.
const AHEAD: u64 = 16 * 1024 * 1024 / BLOCK;

/// How many blocks of a larger file are held, those ahead of the reader included.
const HELD: usize = 24 * 1024 * 1024 / BLOCK as usize;

/// A block this many after the one that arrives next is waited for rather than asked for anew.
const NEAR: u64 = 16;

/// A connection that brings nothing for this long is taken for lost.
const STALL_TIMEOUT: Duration = Duration::from_secs(20);

/// Seconds before a lost connection is tried again, longer each time.
const RETRY_DELAYS: [u64; 5] = [1, 2, 5, 10, 30];

/// The longest such delay while the player has nothing left to play.
const RETRY_DELAY_WAITING: u64 = 3;

#[derive(Default)]
struct State {
    size: Option<u64>,
    blocks: BTreeMap<u64, Arc<Vec<u8>>>,
    /// The block read last.
    at: u64,
    /// The blocks that reads wait for.
    waiting: Vec<u64>,
    error: Option<MediaError>,
}

impl State {
    /// The block to fetch next, if one is needed now. `resting` is when none was before.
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
    /// Something arrived, or nothing more will.
    changed: Condvar,
    /// Another block may be needed.
    wanted: Notify,
}

impl Shared {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().expect("no holder panics")
    }

    fn fail(&self, error: MediaError) {
        self.state().error = Some(error);
        self.changed.notify_all();
    }

    /// Takes in what the server sends from a block on, for as long as that is what is needed.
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

    /// Fetches what is needed until the file is whole, or fails for good.
    async fn run(
        &self,
        source: &impl Source,
        media: &MediaRef,
        turns: &tokio::sync::Mutex<()>,
    ) -> Result<Vec<Arc<Vec<u8>>>, MediaError> {
        // One track at a time: the next one does not take the connection from the current one. An
        // image is small and does not wait.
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
            if turn.is_none() && media.path.starts_with("/media/audio/") {
                turn = Some(turns.lock().await);
                continue;
            }
            match self.receive(source, media, next, &mut failures).await {
                Ok(()) => {}
                // A track that has begun goes on once the connection is back. One that has not
                // makes way for another, which may be on this device.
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

/// The size of the whole file, if the response begins at `start`.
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
    turns: Arc<tokio::sync::Mutex<()>>,
    media: MediaRef,
) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        match shared.run(&*source, &media, &turns).await {
            Ok(blocks) => {
                tauri::async_runtime::spawn_blocking(move || {
                    let wanted = || shared.state().error.is_none();
                    if let Err(error) = cache.put(&media, &blocks, wanted) {
                        eprintln!("could not keep a media file: {error}");
                    }
                });
            }
            Err(error) => shared.fail(error),
        }
    })
}

/// A file being fetched. It stops when the last reader lets go of it.
pub struct Fetch {
    shared: Arc<Shared>,
    task: Mutex<JoinHandle<()>>,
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
        turns: Arc<tokio::sync::Mutex<()>>,
        media: MediaRef,
    ) -> Self {
        let shared = Arc::<Shared>::default();
        let task = Mutex::new(spawn(shared.clone(), source, cache, turns, media));
        Self { shared, task }
    }

    /// Tries again if it failed, for its earlier readers as well.
    pub fn retry<S: Source>(
        &self,
        source: Arc<S>,
        cache: Arc<Cache>,
        turns: Arc<tokio::sync::Mutex<()>>,
        media: MediaRef,
    ) {
        if self.shared.state().error.take().is_some() {
            let task = spawn(self.shared.clone(), source, cache, turns, media);
            *self.task.lock().expect("no holder panics") = task;
        }
    }

    fn stop(&self) {
        self.task.lock().expect("no holder panics").abort();
    }

    /// Ends it for every reader; what has arrived is not kept.
    pub fn fail(&self, error: MediaError) {
        self.stop();
        self.shared.fail(error);
    }

    /// Has the reads that wait look again whether they were closed.
    pub fn wake(&self) {
        // Holding the state, none is between looking and waiting.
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

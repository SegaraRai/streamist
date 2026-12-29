//! Full-image disk cache for web pages. WebViews do not persist these responses: wry marks custom-protocol
//! responses `no-store` on Android, and WebView2 clears its in-memory cache on exit.

use std::{
    collections::HashMap,
    io::Read,
    path::PathBuf,
    sync::{
        Arc, Mutex, Weak,
        atomic::{AtomicU64, Ordering},
    },
};

use tokio::{
    sync::{Mutex as AsyncMutex, OwnedMutexGuard},
    time::timeout,
};

use super::{MediaError, MediaRef, cache::Cache, fetch::STALL_TIMEOUT, source::Source};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Image {
    /// `Content-Type` as the server sent it.
    pub content_type: String,
    pub bytes: Vec<u8>,
}

/// Locks held while an image loads, keyed by `(account, path)`.
type Turns = HashMap<(String, String), Weak<AsyncMutex<()>>>;

pub(super) struct Images {
    cache: Arc<Cache>,
    /// Images being loaded, so that later requests wait for the first.
    loading: Mutex<Turns>,
    /// Sign-out generation counter; in-flight image downloads from before a sign-out are not written to cache.
    sign_outs: Arc<AtomicU64>,
}

impl Images {
    pub fn open(folder: PathBuf, limit: u64) -> std::io::Result<Self> {
        Ok(Self {
            cache: Arc::new(Cache::open(folder, limit)?),
            loading: Mutex::default(),
            sign_outs: Arc::default(),
        })
    }

    /// Returns `media` from the disk cache or fetches it from the server. Disk caching runs in the background
    /// so the caller is not blocked on I/O.
    pub async fn get(&self, source: &impl Source, media: &MediaRef) -> Result<Image, MediaError> {
        if let Some(image) = self.kept(media).await {
            return Ok(image);
        }
        let sign_outs = self.sign_outs.load(Ordering::SeqCst);
        let turn = self.turn(media).lock_owned().await;
        if let Some(image) = self.kept(media).await {
            return Ok(image);
        }
        let image = receive(source, media).await?;
        if image.content_type.starts_with("image/") {
            self.keep(media.clone(), image.clone(), sign_outs, turn);
        }
        Ok(image)
    }

    pub fn forget(&self, account: &str) -> std::io::Result<()> {
        self.sign_outs.fetch_add(1, Ordering::SeqCst);
        self.cache.forget(account)
    }

    fn turn(&self, media: &MediaRef) -> Arc<AsyncMutex<()>> {
        let mut loading = self.loading.lock().expect("no holder panics");
        loading.retain(|_, turn| turn.strong_count() > 0);
        let turn = loading
            .entry((media.account.clone(), media.path.clone()))
            .or_default();
        turn.upgrade().unwrap_or_else(|| {
            let new = Arc::default();
            *turn = Arc::downgrade(&new);
            new
        })
    }

    async fn kept(&self, media: &MediaRef) -> Option<Image> {
        let (cache, media) = (self.cache.clone(), media.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let mut file = cache.get(&media)?;
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).ok()?;
            // The content type comes first, on a line of its own.
            let end = bytes.iter().position(|byte| *byte == b'\n')?;
            let content_type = String::from_utf8(bytes[..end].to_vec()).ok()?;
            bytes.drain(..=end);
            Some(Image {
                content_type,
                bytes,
            })
        })
        .await
        .ok()?
    }

    fn keep(&self, media: MediaRef, image: Image, sign_outs: u64, turn: OwnedMutexGuard<()>) {
        let (cache, now) = (self.cache.clone(), self.sign_outs.clone());
        tauri::async_runtime::spawn_blocking(move || {
            let head = format!("{}\n", image.content_type).into_bytes();
            let wanted = || now.load(Ordering::SeqCst) == sign_outs;
            if let Err(error) = cache.put(&media, &[head.into(), image.bytes.into()], wanted) {
                log::warn!("failed to cache image: {error}");
            }
            drop(turn);
        });
    }
}

async fn receive(source: &impl Source, media: &MediaRef) -> Result<Image, MediaError> {
    let mut response = timeout(STALL_TIMEOUT, source.fetch(media, 0))
        .await
        .map_err(|_| MediaError::Unreachable)??;
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let mut bytes = Vec::new();
    while let Some(chunk) = timeout(STALL_TIMEOUT, response.chunk())
        .await
        .map_err(|_| MediaError::Unreachable)?
        .map_err(|_| MediaError::Unreachable)?
    {
        bytes.extend_from_slice(&chunk);
    }
    Ok(Image {
        content_type,
        bytes,
    })
}

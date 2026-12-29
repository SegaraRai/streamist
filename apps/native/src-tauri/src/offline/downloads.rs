//! Background worker that sequentially downloads queued offline tracks and artwork.

use std::{collections::HashSet, future::Future, sync::Arc, time::Duration};

use tokio::{io::AsyncWriteExt, sync::Notify};

use crate::auth::{AuthError, accounts::Accounts};

use super::{Notice, Offline, OfflineError, database::Waiting};

/// Backoff delays (in seconds) between retry passes after interrupted downloads.
const RETRY_DELAYS: [u64; 4] = [30, 60, 120, 300];

/// Idle timeout before a stalled download response is treated as disconnected.
const STALL_TIMEOUT: Duration = Duration::from_secs(60);

/// Error classification for an offline file download.
#[derive(Debug)]
pub enum DownloadError {
    /// Transient network, auth, or server error; retry later.
    Interrupted,
    /// File not found or invalid on the server.
    Missing,
    Full,
    Stopped,
}

/// Source for fetching remote media files.
pub trait Source: Send + Sync + 'static {
    fn fetch(
        &self,
        account: &str,
        profile: &str,
        path: &str,
    ) -> impl Future<Output = Result<reqwest::Response, DownloadError>> + Send;
}

impl Source for Accounts {
    async fn fetch(
        &self,
        account: &str,
        profile: &str,
        path: &str,
    ) -> Result<reqwest::Response, DownloadError> {
        let response = async {
            let scope = self.scope(account, profile)?;
            let source = scope.auth.media_source_for_path(path);
            scope.media_response(source.as_str(), None).await
        }
        .await;
        match response {
            Ok(response) => match response.status().as_u16() {
                200..=299 => Ok(response),
                401 | 408 | 429 | 500.. => Err(DownloadError::Interrupted),
                _ => Err(DownloadError::Missing),
            },
            Err(AuthError::InvalidResponse(_)) => Err(DownloadError::Missing),
            Err(_) => Err(DownloadError::Interrupted),
        }
    }
}

/// Handle to the active download so removing its track can cancel it immediately.
pub struct Download {
    pub account: String,
    pub profile: String,
    pub id: String,
    stop: Arc<Notify>,
}

fn write_error(error: &std::io::Error) -> DownloadError {
    log::error!("could not store a media file: {error}");
    if error.kind() == std::io::ErrorKind::StorageFull {
        DownloadError::Full
    } else {
        DownloadError::Interrupted
    }
}

impl<S: Source> Offline<S> {
    pub(super) fn stop(&self, which: impl Fn(&Download) -> bool) {
        let current = self.current.lock().expect("no download panics");
        if let Some(download) = current.as_ref().filter(|download| which(download)) {
            download.stop.notify_one();
        }
    }

    /// Returns `true` if a folder relocation is in progress (downloads pause until it finishes).
    fn is_moving(&self) -> bool {
        self.folder.moving.lock().expect("no move panics").is_some()
    }

    pub async fn run(self) {
        let mut failures = 0;
        self.wake.notified().await;
        loop {
            let interrupted = self.pass().await.unwrap_or_else(|error| {
                log::warn!("offline downloads stopped: {error}");
                true
            });
            if interrupted {
                let delay = RETRY_DELAYS[failures.min(RETRY_DELAYS.len() - 1)];
                failures += 1;
                tokio::select! {
                    () = self.wake.notified() => failures = 0,
                    () = tokio::time::sleep(Duration::from_secs(delay)) => {}
                }
            } else {
                failures = 0;
                self.wake.notified().await;
            }
        }
    }

    /// Downloads all queued tracks and their artwork. Returns `true` if any tracks remain queued
    /// due to unreachable servers.
    pub(super) async fn pass(&self) -> Result<bool, OfflineError> {
        let _writing = self.writing.lock().await;
        if !self.reach()? {
            return Ok(true);
        }
        let mut skipped = HashSet::new();
        let mut incomplete = HashSet::new();
        while !self.is_moving()
            && let Some(track) = self.database.next_waiting(&skipped)?
        {
            let stop = Arc::new(Notify::new());
            *self.current.lock().expect("no download panics") = Some(Download {
                account: track.account.clone(),
                profile: track.profile.clone(),
                id: track.id.clone(),
                stop: stop.clone(),
            });
            let result = tokio::select! {
                result = self.download(&track) => result,
                () = stop.notified() => Err(DownloadError::Stopped),
            };
            *self.current.lock().expect("no download panics") = None;
            match result {
                Ok(()) => {
                    if self.database.saved(&track)? {
                        (self.tell)(&track.account, &track.profile, Notice::Changed);
                    } else {
                        self.remove_unneeded()?;
                    }
                }
                Err(DownloadError::Stopped) => {
                    self.remove_unneeded()?;
                }
                Err(DownloadError::Interrupted) => {
                    skipped.insert(track.account);
                }
                Err(DownloadError::Missing) => {
                    self.remove(
                        &track.account,
                        &track.profile,
                        std::slice::from_ref(&track.id),
                    )?;
                    incomplete.insert((track.account, track.profile));
                }
                Err(DownloadError::Full) => {
                    for (account, profile) in self.database.drop_waiting()? {
                        (self.tell)(&account, &profile, Notice::Full);
                        (self.tell)(&account, &profile, Notice::Changed);
                    }
                    self.remove_unneeded()?;
                }
            }
        }
        for (account, profile) in incomplete {
            (self.tell)(&account, &profile, Notice::Missing);
        }
        // Files replaced or removed while downloading may no longer be needed.
        self.remove_unneeded()?;
        Ok(!skipped.is_empty())
    }

    async fn download(&self, track: &Waiting) -> Result<(), DownloadError> {
        for image in &track.images {
            match self
                .download_file(&track.account, &track.profile, image)
                .await
            {
                // Missing artwork does not prevent saving the track audio.
                Err(DownloadError::Missing) => {}
                result => result?,
            }
        }
        self.download_file(&track.account, &track.profile, &track.path)
            .await
    }

    async fn download_file(
        &self,
        account: &str,
        profile: &str,
        path: &str,
    ) -> Result<(), DownloadError> {
        let file = self.path(account, path).ok_or(DownloadError::Missing)?;
        let database = |error: rusqlite::Error| {
            log::error!("could not record a media file: {error}");
            DownloadError::Interrupted
        };
        let stored = {
            let _files = self.files.lock().expect("no removal panics");
            self.database.file(account, path).map_err(database)?
        };
        if stored.is_some() {
            return Ok(());
        }
        let mut response =
            tokio::time::timeout(STALL_TIMEOUT, self.source.fetch(account, profile, path))
                .await
                .map_err(|_| DownloadError::Interrupted)??;
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_owned();
        tokio::fs::create_dir_all(self.folder.path().join(account))
            .await
            .map_err(|error| write_error(&error))?;
        let unfinished = file.with_added_extension("download");
        let written = async {
            let mut output = tokio::fs::File::create(&unfinished)
                .await
                .map_err(|error| write_error(&error))?;
            let mut bytes = 0_u64;
            while let Some(chunk) = tokio::time::timeout(STALL_TIMEOUT, response.chunk())
                .await
                .map_err(|_| DownloadError::Interrupted)?
                .map_err(|_| DownloadError::Interrupted)?
            {
                bytes += chunk.len() as u64;
                output
                    .write_all(&chunk)
                    .await
                    .map_err(|error| write_error(&error))?;
            }
            output
                .sync_all()
                .await
                .map_err(|error| write_error(&error))?;
            drop(output);
            tokio::fs::rename(&unfinished, &file)
                .await
                .map_err(|error| write_error(&error))?;
            Ok(bytes)
        }
        .await;
        if written.is_err() {
            let _ = tokio::fs::remove_file(&unfinished).await;
        }
        self.database
            .put_file(account, path, &content_type, written?)
            .map_err(database)
    }
}

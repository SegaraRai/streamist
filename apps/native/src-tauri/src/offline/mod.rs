//! Host-owned offline storage: SQLite metadata and downloaded media files in the app data
//! directory or a user-selected folder, with a background downloader independent of open pages.

pub mod commands;
mod database;
mod downloads;
mod error;
mod folder;
mod library;
mod model;
mod player;
mod queries;
mod service;
pub mod sync;

pub use database::Database;
pub use error::OfflineError;
#[cfg(target_os = "windows")]
pub use folder::prepare_data_move;
pub use library::LibraryError;
#[cfg(test)]
pub use library::Step;
pub use model::{Notice, OfflineTrack, SavedTrack, Snapshot};
pub use player::Opening;
pub use service::{Offline, file_name, safe_id, start, tell_pages_of};

/// Minimum free disk space reserved on the storage volume (in bytes).
pub const RESERVED_BYTES: u64 = 500_000_000;

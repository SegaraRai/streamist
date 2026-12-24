//! The music saved on this device, which the host owns: it keeps the record of it in SQLite and
//! its files in the app's data directory or a folder the user chose, and downloads what waits
//! whether or not a page shows it. Pages choose tracks and show what the host reports.

pub mod commands;
mod database;
mod downloads;
mod error;
mod folder;
mod library;
mod model;
mod player;
mod service;

pub use error::OfflineError;
pub use library::Kept;
pub use model::{Notice, OfflineTrack, SavedTrack, Snapshot};
pub use player::Opening;
pub use service::{Offline, file_name, start, tell_pages_of};

/// Left free on the device.
pub const RESERVED_BYTES: u64 = 500_000_000;

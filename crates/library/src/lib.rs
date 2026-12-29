//! Copies of libraries on a device, one for each account and profile, in SQLite. They hold what the
//! server shows of a library and answer the same requests, with the same JSON, as
//! `apps/api/src/library/parts.ts` and `search.ts` do.

mod answer;
mod artist_counts;
mod ids;
mod queries;
mod read;
mod request;
mod schema;
mod search;
mod store;

pub use answer::{answer, page};
pub use artist_counts::ArtistCounts;
pub use ids::unpack_ids;
pub use read::{Kind, Reader, Stretch, StretchRequest};
pub use request::{Besides, Played, Request};
pub use schema::SCHEMA;
pub use store::Store;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

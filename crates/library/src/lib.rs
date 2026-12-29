//! Per-(account, profile) local SQLite replicas of the library. They mirror the server's visible
//! library state and serve the same JSON responses as `apps/api/src/library/parts.ts` and `search.ts`.

mod album_order;
mod answer;
mod artist_counts;
mod ids;
mod queries;
mod read;
mod request;
mod schema;
mod search;
mod shuffle;
mod store;

pub use album_order::Order;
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

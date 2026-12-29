use std::{
    collections::HashMap,
    sync::{Mutex, MutexGuard, PoisonError},
};

use rusqlite::Connection;

use crate::{Result, queries::GetDatabaseState};

/// How many tracks an artist performs, how many credit them in any role, and how many albums are
/// theirs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct ArtistCount {
    pub performed: u32,
    pub credited: u32,
    pub albums: u32,
}

#[derive(Debug, Default)]
struct Kept {
    /// Distinguishes database revisions visible to a connection.
    state: (i64, i64),
    counts: HashMap<(i64, String), ArtistCount>,
}

/// Caches per-artist track and album counts until the database changes. Nearly every page references
/// artists, and counting a prolific artist is expensive. Must be used with a single connection.
#[derive(Debug, Default)]
pub struct ArtistCounts(Mutex<Kept>);

impl ArtistCounts {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Invalidates cached counts if the database has changed since the last read. Concurrent writes
    /// during a read are picked up on the next request.
    pub(crate) fn refresh(&self, connection: &Connection) -> Result<()> {
        let seen = GetDatabaseState.run(connection)?;
        let state = (seen.others, seen.own);
        let mut kept = self.kept();
        if kept.state != state {
            kept.state = state;
            kept.counts.clear();
        }
        Ok(())
    }

    pub(crate) fn get(&self, copy: i64, artist: &str) -> Option<ArtistCount> {
        self.kept().counts.get(&(copy, artist.to_owned())).copied()
    }

    pub(crate) fn put(&self, copy: i64, artist: &str, count: ArtistCount) {
        self.kept().counts.insert((copy, artist.to_owned()), count);
    }
}

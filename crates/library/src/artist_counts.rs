use std::{
    collections::HashMap,
    sync::{Mutex, MutexGuard, PoisonError},
};

use rusqlite::Connection;

use crate::Result;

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
    /// Tells apart the states of the database that a connection sees.
    state: (i64, i64),
    counts: HashMap<(i64, String), ArtistCount>,
}

/// Keeps what was counted for artists until the database changes. Nearly every page names artists,
/// and one who is on much of a library takes long to count. Use it with one connection only.
#[derive(Debug, Default)]
pub struct ArtistCounts(Mutex<Kept>);

impl ArtistCounts {
    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Forgets what was counted before the last change. Changes that come while a page is read are
    /// noticed by the next page.
    pub(crate) fn refresh(&self, connection: &Connection) -> Result<()> {
        // The first number follows other connections, the second one this connection.
        let state = connection
            .prepare_cached("SELECT data_version, total_changes() FROM pragma_data_version")?
            .query_row([], |row| Ok((row.get(0)?, row.get(1)?)))?;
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

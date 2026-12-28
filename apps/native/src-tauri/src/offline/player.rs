//! Local SQLite persistence for the native playback session: last queue state, unsent play
//! history entries.

use rusqlite::{OptionalExtension, params};

use super::{database::Database, library::LibraryError};

type Result<T> = std::result::Result<T, LibraryError>;

/// Persisted `OpenMessage` (from `packages/player/src/host/protocol.ts`) from the last active page.
#[derive(Debug, PartialEq, Eq)]
pub struct Opening {
    pub account: String,
    pub profile: String,
    pub message: String,
}

impl Database {
    pub fn player(&self, account: &str, profile: &str) -> Result<Option<String>> {
        Ok(self
            .lock()
            .prepare_cached("SELECT state FROM player WHERE account = ?1 AND profile = ?2")?
            .query_row([account, profile], |row| row.get(0))
            .optional()?)
    }

    pub fn save_player(&self, account: &str, profile: &str, state: &str) -> Result<()> {
        self.lock()
            .prepare_cached(
                "INSERT OR REPLACE INTO player (account, profile, state) VALUES (?1, ?2, ?3)",
            )?
            .execute([account, profile, state])?;
        Ok(())
    }

    pub fn opening(&self) -> Result<Option<Opening>> {
        Ok(self
            .lock()
            .query_row("SELECT account, profile, message FROM opening", [], |row| {
                Ok(Opening {
                    account: row.get(0)?,
                    profile: row.get(1)?,
                    message: row.get(2)?,
                })
            })
            .optional()?)
    }

    pub fn save_opening(&self, opening: &Opening) -> Result<()> {
        self.lock().execute(
            "INSERT OR REPLACE INTO opening (only, account, profile, message)
             VALUES (0, ?1, ?2, ?3)",
            [&opening.account, &opening.profile, &opening.message],
        )?;
        Ok(())
    }

    pub fn forget_opening(&self) -> Result<()> {
        self.lock().execute("DELETE FROM opening", [])?;
        Ok(())
    }

    pub fn save_play(
        &self,
        account: &str,
        profile: &str,
        id: &str,
        play: &str,
        open: bool,
    ) -> Result<()> {
        self.lock()
            .prepare_cached(
                "INSERT OR REPLACE INTO play (account, profile, id, open, play)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?
            .execute(params![account, profile, id, open, play])?;
        Ok(())
    }

    /// Returns up to `limit` completed unsent plays ordered oldest-first as a JSON array.
    pub fn waiting_plays(&self, account: &str, profile: &str, limit: u32) -> Result<String> {
        let connection = self.lock();
        // Play IDs are time-ordered UUIDv7 strings.
        let plays = connection
            .prepare_cached(
                "SELECT play FROM play WHERE account = ?1 AND profile = ?2 AND NOT open
                 ORDER BY id LIMIT ?3",
            )?
            .query_map(params![account, profile, limit], |row| {
                row.get::<_, String>(0)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(format!("[{}]", plays.join(",")))
    }

    pub fn remove_plays(&self, account: &str, profile: &str, ids: &[String]) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        for id in ids {
            transaction
                .prepare_cached("DELETE FROM play WHERE account = ?1 AND profile = ?2 AND id = ?3")?
                .execute([account, profile, id])?;
        }
        Ok(transaction.commit()?)
    }

    /// Marks any open plays left over from a previous run as closed so they can be uploaded.
    pub fn end_open_plays(&self) -> Result<()> {
        self.lock()
            .execute("UPDATE play SET open = 0 WHERE open", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_plays_until_they_are_sent() {
        let database = Database::in_memory();
        let waiting = |limit| database.waiting_plays("a", "owner", limit).unwrap();
        database.save_play("a", "owner", "2", "2", true).unwrap();
        database.save_play("a", "owner", "1", "1", false).unwrap();
        database.save_play("a", "other", "3", "3", false).unwrap();
        assert_eq!(waiting(10), "[1]");

        // Simulate the app closing while the second play was still open.
        database.end_open_plays().unwrap();
        assert_eq!(waiting(10), "[1,2]");
        assert_eq!(waiting(1), "[1]");
        database.remove_plays("a", "owner", &["1".into()]).unwrap();
        assert_eq!(waiting(10), "[2]");

        database.save_player("a", "owner", "{}").unwrap();
        assert_eq!(
            database.player("a", "owner").unwrap().as_deref(),
            Some("{}")
        );
        let opening = |account: &str| Opening {
            account: account.into(),
            profile: "owner".into(),
            message: "{}".into(),
        };
        database.save_opening(&opening("b")).unwrap();
        database.save_opening(&opening("a")).unwrap();
        assert_eq!(database.opening().unwrap(), Some(opening("a")));
        database.forget_account("b").unwrap();
        assert!(database.opening().unwrap().is_some());

        database.forget_account("a").unwrap();
        assert_eq!(database.opening().unwrap(), None);
        assert_eq!(waiting(10), "[]");
        assert_eq!(database.player("a", "owner").unwrap(), None);
    }
}

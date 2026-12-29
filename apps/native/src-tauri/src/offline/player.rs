//! Local SQLite persistence for the native playback session: last queue state, unsent play
//! history entries.

use super::{database::Database, library::LibraryError, queries::*};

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
        Ok(GetPlayer { account, profile }.run(&self.lock())?)
    }

    pub fn save_player(&self, account: &str, profile: &str, state: &str) -> Result<()> {
        PutPlayer {
            account,
            profile,
            state,
        }
        .run(&self.lock())?;
        Ok(())
    }

    pub fn opening(&self) -> Result<Option<Opening>> {
        let opening = GetOpening.run(&self.lock())?;
        Ok(opening.map(|row| Opening {
            account: row.account,
            profile: row.profile,
            message: row.message,
        }))
    }

    pub fn save_opening(&self, opening: &Opening) -> Result<()> {
        PutOpening {
            account: &opening.account,
            profile: &opening.profile,
            message: &opening.message,
        }
        .run(&self.lock())?;
        Ok(())
    }

    pub fn forget_opening(&self) -> Result<()> {
        DeleteOpening.run(&self.lock())?;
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
        PutPlay {
            account,
            profile,
            id,
            open,
            play,
        }
        .run(&self.lock())?;
        Ok(())
    }

    /// Returns up to `limit` completed unsent plays ordered oldest-first as a JSON array.
    pub fn waiting_plays(&self, account: &str, profile: &str, limit: u32) -> Result<String> {
        let plays = ListWaitingPlays {
            account,
            profile,
            limit: limit.into(),
        }
        .run(&self.lock())?;
        Ok(format!("[{}]", plays.join(",")))
    }

    pub fn remove_plays(&self, account: &str, profile: &str, ids: &[String]) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        for id in ids {
            DeletePlay {
                account,
                profile,
                id,
            }
            .run(&transaction)?;
        }
        Ok(transaction.commit()?)
    }

    /// Marks any open plays left over from a previous run as closed so they can be uploaded.
    pub fn end_open_plays(&self) -> Result<()> {
        EndOpenPlays.run(&self.lock())?;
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

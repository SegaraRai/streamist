//! Local SQLite persistence for the native playback session: last queue state, unsent play
//! history entries, and compact library queries for playback ordering.

use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
};

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::{database::Database, library::LibraryError};

type Result<T> = std::result::Result<T, LibraryError>;

/// Persisted `OpenMessage` (from `packages/player/src/host/protocol.ts`) from the last active page.
#[derive(Debug, PartialEq, Eq)]
pub struct Opening {
    pub account: String,
    pub profile: String,
    pub message: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Credit<'a> {
    #[serde(borrow)]
    artist_id: Cow<'a, str>,
    #[serde(borrow)]
    role: Cow<'a, str>,
}

/// Subset of track/album entity fields used for sorting and resolving related artists/tags.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Described<'a> {
    #[serde(borrow)]
    id: Cow<'a, str>,
    #[serde(borrow, default)]
    album_id: Cow<'a, str>,
    #[serde(default)]
    disc_number: Option<i64>,
    #[serde(default)]
    track_number: Option<i64>,
    #[serde(borrow, default)]
    created_at: Option<Cow<'a, str>>,
    #[serde(borrow, default)]
    credits: Vec<Credit<'a>>,
    #[serde(borrow, default)]
    tag_ids: Option<Vec<Cow<'a, str>>>,
}

/// Compact array-encoded track tuple consumed by `HostLibrary` for large libraries.
#[derive(Serialize)]
struct Line(
    String,
    String,
    Option<i64>,
    Option<i64>,
    Option<String>,
    Vec<(String, String)>,
);

#[derive(Serialize)]
struct Lines {
    tracks: Vec<Line>,
    albums: BTreeMap<String, Vec<String>>,
}

fn entity(
    connection: &Connection,
    account: &str,
    profile: &str,
    key: &str,
) -> Result<Option<String>> {
    Ok(connection
        .prepare_cached(
            "SELECT value FROM entity WHERE account = ?1 AND profile = ?2 AND key = ?3",
        )?
        .query_row([account, profile, key], |row| row.get(0))
        .optional()?)
}

impl Database {
    /// Returns compact JSON track ordering and album-artist index for the cached library, or `None`
    /// if no library is cached.
    pub fn library_lines(&self, account: &str, profile: &str) -> Result<Option<String>> {
        let connection = self.lock();
        let present = connection
            .prepare_cached("SELECT 1 FROM library WHERE account = ?1 AND profile = ?2")?
            .exists([account, profile])?;
        if !present {
            return Ok(None);
        }
        // ASCII `;` immediately follows `:`, matching all keys with the `{prefix}:` prefix.
        let mut entities = connection.prepare_cached(
            "SELECT value FROM entity WHERE account = ?1 AND profile = ?2
             AND key > ?3 || ':' AND key < ?3 || ';'",
        )?;
        let mut lines = Lines {
            tracks: Vec::new(),
            albums: BTreeMap::new(),
        };
        let mut albums = entities.query([account, profile, "album"])?;
        while let Some(row) = albums.next()? {
            let album: Described<'_> =
                serde_json::from_str(row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?)?;
            let primary = album
                .credits
                .iter()
                .filter(|credit| credit.role == "primary");
            lines.albums.insert(
                album.id.to_string(),
                primary.map(|credit| credit.artist_id.to_string()).collect(),
            );
        }
        drop(albums);
        let mut tracks = entities.query([account, profile, "track"])?;
        while let Some(row) = tracks.next()? {
            let track: Described<'_> =
                serde_json::from_str(row.get_ref(0)?.as_str().map_err(rusqlite::Error::from)?)?;
            lines.tracks.push(Line(
                track.id.into_owned(),
                track.album_id.into_owned(),
                track.disc_number,
                track.track_number,
                track.created_at.map(Cow::into_owned),
                track
                    .credits
                    .into_iter()
                    .map(|credit| (credit.artist_id.into_owned(), credit.role.into_owned()))
                    .collect(),
            ));
        }
        Ok(Some(serde_json::to_string(&lines)?))
    }

    /// Returns a JSON array containing the cached track entity and its referenced album, artists, and tags.
    pub fn track_entities(&self, account: &str, profile: &str, id: &str) -> Result<String> {
        let connection = self.lock();
        let find = |key: &str| entity(&connection, account, profile, key);
        let mut found = Vec::new();
        let mut named = BTreeSet::new();
        let mut name = |value: &str| -> Result<String> {
            let described: Described<'_> = serde_json::from_str(value)?;
            for credit in &described.credits {
                named.insert(format!("artist:{}", credit.artist_id));
            }
            for tag in described.tag_ids.iter().flatten() {
                named.insert(format!("tag:{tag}"));
            }
            Ok(format!("album:{}", described.album_id))
        };
        if let Some(track) = find(&format!("track:{id}"))? {
            let album = find(&name(&track)?)?;
            found.push(track);
            if let Some(album) = album {
                name(&album)?;
                found.push(album);
            }
        }
        for key in &named {
            found.extend(find(key)?);
        }
        Ok(format!("[{}]", found.join(",")))
    }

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

    /// Returns the cached library revision, or `None` if no library is stored.
    pub fn library_revision(&self, account: &str, profile: &str) -> Result<Option<i64>> {
        Ok(self
            .lock()
            .prepare_cached("SELECT revision FROM library WHERE account = ?1 AND profile = ?2")?
            .query_row([account, profile], |row| row.get(0))
            .optional()?)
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
    use serde_json::{Value, json};

    use super::*;

    fn with_library() -> Database {
        let database = Database::in_memory();
        let body = json!({ "data": {
            "session": {}, "profiles": { "activeProfileId": null },
            "library": { "revision": 1, "entities": [
                { "entityType": "track", "id": "t1", "albumId": "b", "title": "\"One\"",
                  "discNumber": 1, "trackNumber": 2, "createdAt": "2026-01-01T00:00:00Z",
                  "credits": [{ "artistId": "x", "role": "primary" }], "tagIds": ["g"] },
                { "entityType": "track", "id": "t2", "albumId": "gone", "credits": [] },
                { "entityType": "album", "id": "b",
                  "credits": [{ "artistId": "y", "role": "primary" },
                              { "artistId": "z", "role": "featured" }] },
                { "entityType": "artist", "id": "x" },
                { "entityType": "artist", "id": "y" },
                { "entityType": "artist", "id": "other" },
                { "entityType": "tag", "id": "g" },
            ] },
        } });
        database
            .save_aggregate("a", "owner", body.to_string().as_bytes())
            .unwrap();
        database
    }

    #[test]
    fn describes_a_library_in_lines_and_a_track_whole() {
        let database = with_library();
        assert_eq!(database.library_lines("a", "other").unwrap(), None);
        let lines = database.library_lines("a", "owner").unwrap().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&lines).unwrap(),
            json!({
                "tracks": [
                    ["t1", "b", 1, 2, "2026-01-01T00:00:00Z", [["x", "primary"]]],
                    ["t2", "gone", null, null, null, []],
                ],
                "albums": { "b": ["y"] },
            })
        );

        let ids = |id: &str| -> Vec<String> {
            let found = database.track_entities("a", "owner", id).unwrap();
            serde_json::from_str::<Vec<Value>>(&found)
                .unwrap()
                .iter()
                .map(|entity| entity["id"].as_str().unwrap().to_owned())
                .collect()
        };
        assert_eq!(ids("t1"), ["t1", "b", "x", "y", "g"]);
        assert_eq!(ids("t2"), ["t2"]);
        assert!(ids("t3").is_empty());
    }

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

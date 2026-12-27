//! Caches each profile's library from intercepted API responses so pages can render offline.

use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use super::database::Database;

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
}

type Result<T> = std::result::Result<T, LibraryError>;

#[derive(Deserialize)]
struct Answer<T> {
    data: T,
}

#[derive(Deserialize, Serialize)]
struct Bootstrap {
    revision: i64,
    entities: Vec<Box<RawValue>>,
}

#[derive(Deserialize)]
struct Changes {
    mode: String,
    entities: Vec<Box<RawValue>>,
    deleted: Vec<Entity>,
    revision: i64,
    changed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entity {
    entity_type: String,
    id: String,
}

impl Entity {
    fn key(&self) -> String {
        format!("{}:{}", self.entity_type, self.id)
    }
}

/// Maximum entity count included inline during SSR; larger libraries are loaded client-side.
const WHOLE_LIBRARY_ENTITIES: i64 = 300;

/// Partial-library metadata marker indicating an empty SSR payload (`view: "none"`).
const NO_PART: &str =
    r#"{"view":"none","counts":{"album":0,"artist":0,"playlist":0,"track":0},"trackCounts":{}}"#;

/// Result of applying a library sync response to the local cache.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    /// Sync response did not match the cached revision; a full bootstrap fetch is required.
    Missed,
    /// Library was already up to date.
    Unchanged,
    Changed,
}

/// Cached `GET /api/bootstrap` response payload and metadata.
#[derive(Debug, PartialEq, Eq)]
pub struct SavedBootstrap {
    /// Stored session and profiles JSON.
    pub session: String,
    /// The `x-streamist-profile-id` header.
    pub profile_id: Option<String>,
    pub body: String,
}

fn clear(transaction: &Transaction<'_>, account: &str, profile: &str) -> rusqlite::Result<usize> {
    transaction.execute(
        "DELETE FROM entity WHERE account = ?1 AND profile = ?2",
        [account, profile],
    )
}

fn put(
    transaction: &Transaction<'_>,
    account: &str,
    profile: &str,
    entities: &[Box<RawValue>],
) -> Result<()> {
    let mut insert = transaction.prepare_cached(
        "INSERT OR REPLACE INTO entity (account, profile, key, value) VALUES (?1, ?2, ?3, ?4)",
    )?;
    for entity in entities {
        let key = serde_json::from_str::<Entity>(entity.get())?.key();
        insert.execute([account, profile, &key, entity.get()])?;
    }
    Ok(())
}

impl Database {
    /// Saves a full bootstrap response for offline use, ignoring partial page responses so they
    /// never overwrite the cached library.
    pub fn save_aggregate(&self, account: &str, profile: &str, body: &[u8]) -> Result<Kept> {
        #[derive(Deserialize)]
        struct Aggregate {
            session: serde_json::Value,
            profiles: serde_json::Value,
            library: Library,
        }
        #[derive(Deserialize)]
        struct Library {
            revision: i64,
            entities: Vec<Box<RawValue>>,
            part: Option<serde::de::IgnoredAny>,
        }
        let Answer { data } = serde_json::from_slice::<Answer<Aggregate>>(body)?;
        if data.library.part.is_some() {
            return Ok(Kept::Unchanged);
        }
        let profile_id = data.profiles["activeProfileId"].as_str();
        let metadata = serde_json::json!({
            "session": data.session,
            "profiles": data.profiles,
        });
        self.store_library(
            account,
            profile,
            &metadata.to_string(),
            profile_id,
            Bootstrap {
                revision: data.library.revision,
                entities: data.library.entities,
            },
        )?;
        Ok(Kept::Changed)
    }

    fn store_library(
        &self,
        account: &str,
        profile: &str,
        session: &str,
        profile_id: Option<&str>,
        data: Bootstrap,
    ) -> Result<()> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        clear(&transaction, account, profile)?;
        put(&transaction, account, profile, &data.entities)?;
        transaction.execute(
            "INSERT OR REPLACE INTO library (account, profile, revision, session, profile_id)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![account, profile, data.revision, session, profile_id],
        )?;
        Ok(transaction.commit()?)
    }

    /// Applies a `GET /api/library/sync?after={after}` response; ignores deltas that do not match
    /// the cached revision.
    pub fn save_changes(
        &self,
        account: &str,
        profile: &str,
        after: i64,
        body: &[u8],
    ) -> Result<Kept> {
        let Answer { data } = serde_json::from_slice::<Answer<Changes>>(body)?;
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let revision: Option<i64> = transaction
            .query_row(
                "SELECT revision FROM library WHERE account = ?1 AND profile = ?2",
                [account, profile],
                |row| row.get(0),
            )
            .optional()?;
        let whole = data.changed && data.mode == "snapshot";
        if revision.is_none_or(|revision| !whole && revision != after) {
            return Ok(Kept::Missed);
        }
        if !data.changed {
            return Ok(Kept::Unchanged);
        }
        if whole {
            clear(&transaction, account, profile)?;
        }
        for entity in &data.deleted {
            transaction.execute(
                "DELETE FROM entity WHERE account = ?1 AND profile = ?2 AND key = ?3",
                [account, profile, &entity.key()],
            )?;
        }
        put(&transaction, account, profile, &data.entities)?;
        transaction.execute(
            "UPDATE library SET revision = ?3 WHERE account = ?1 AND profile = ?2",
            params![account, profile, data.revision],
        )?;
        transaction.commit()?;
        Ok(Kept::Changed)
    }

    /// Returns the cached library formatted as a `GET /api/bootstrap` response. When `rendering`
    /// is `true` (SSR) and the entity count exceeds `WHOLE_LIBRARY_ENTITIES`, omits entities so the
    /// client loads them directly.
    pub fn saved_bootstrap(
        &self,
        account: &str,
        profile: &str,
        rendering: bool,
    ) -> Result<Option<SavedBootstrap>> {
        let connection = self.lock();
        let Some((revision, session, profile_id)) = connection
            .query_row(
                "SELECT revision, session, profile_id FROM library
                 WHERE account = ?1 AND profile = ?2",
                [account, profile],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?
        else {
            return Ok(None);
        };
        if rendering {
            let count: i64 = connection.query_row(
                "SELECT COUNT(*) FROM entity WHERE account = ?1 AND profile = ?2",
                [account, profile],
                |row| row.get(0),
            )?;
            if count > WHOLE_LIBRARY_ENTITIES {
                return Ok(Some(SavedBootstrap {
                    session,
                    profile_id,
                    body: format!(
                        r#"{{"ok":true,"data":{{"revision":{revision},"entities":[],"part":{NO_PART}}}}}"#
                    ),
                }));
            }
        }
        let mut statement = connection.prepare_cached(
            "SELECT value FROM entity WHERE account = ?1 AND profile = ?2 ORDER BY key",
        )?;
        let mut rows = statement.query([account, profile])?;
        let mut entities = Vec::new();
        while let Some(row) = rows.next()? {
            entities.push(RawValue::from_string(row.get(0)?)?);
        }
        let data = serde_json::to_string(&Bootstrap { revision, entities })?;
        Ok(Some(SavedBootstrap {
            session,
            profile_id,
            body: format!(r#"{{"ok":true,"data":{data}}}"#),
        }))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn entity(id: &str, title: &str) -> Value {
        json!({ "entityType": "track", "id": id, "title": title })
    }

    fn bootstrap(database: &Database, profile: &str, revision: i64, entities: &[Value]) {
        let body = json!({
            "ok": true,
            "data": {
                "session": { "revision": revision },
                "profiles": { "activeProfileId": "p", "profiles": [] },
                "library": { "revision": revision, "entities": entities },
            }
        });
        database
            .save_aggregate("a", profile, body.to_string().as_bytes())
            .unwrap();
    }

    fn changes(
        database: &Database,
        after: i64,
        mode: &str,
        entities: &[Value],
        deleted: &[&str],
    ) -> bool {
        let deleted: Vec<_> = deleted
            .iter()
            .map(|id| json!({ "entityType": "track", "id": id }))
            .collect();
        let body = json!({ "ok": true, "data": {
            "mode": mode, "entities": entities, "deleted": deleted,
            "revision": after + 1, "changed": true,
        } });
        database
            .save_changes("a", "owner", after, body.to_string().as_bytes())
            .unwrap()
            == Kept::Changed
    }

    fn saved(database: &Database, profile: &str) -> Value {
        let saved = database
            .saved_bootstrap("a", profile, false)
            .unwrap()
            .unwrap();
        assert!(saved.session.starts_with('{'));
        assert_eq!(saved.profile_id.as_deref(), Some("p"));
        serde_json::from_str::<Value>(&saved.body).unwrap()["data"].clone()
    }

    #[test]
    fn keeps_the_library_in_step_with_the_answers_that_pass() {
        let database = Database::in_memory();
        assert_eq!(database.saved_bootstrap("a", "owner", false).unwrap(), None);
        // Ignore sync responses when no initial library snapshot has been cached yet.
        assert!(!changes(
            &database,
            4,
            "snapshot",
            &[entity("1", "One")],
            &[]
        ));
        assert_eq!(database.saved_bootstrap("a", "owner", false).unwrap(), None);

        bootstrap(
            &database,
            "owner",
            5,
            &[entity("1", "One"), entity("2", "Two")],
        );
        bootstrap(&database, "kids", 5, &[entity("1", "One")]);
        assert!(changes(
            &database,
            5,
            "delta",
            &[entity("1", "Uno"), entity("3", "Three")],
            &["2"],
        ));
        let current =
            json!({ "revision": 6, "entities": [entity("1", "Uno"), entity("3", "Three")] });
        assert_eq!(saved(&database, "owner"), current);
        assert_eq!(saved(&database, "kids")["revision"], 5);

        // A revision gap rejects delta updates, whereas a full snapshot replaces the cached state.
        assert!(!changes(&database, 8, "delta", &[entity("4", "Four")], &[]));
        assert_eq!(saved(&database, "owner"), current);
        assert!(changes(
            &database,
            8,
            "snapshot",
            &[entity("4", "Four")],
            &[]
        ));
        assert_eq!(
            saved(&database, "owner"),
            json!({ "revision": 9, "entities": [entity("4", "Four")] })
        );
    }

    #[test]
    fn leaves_a_large_library_out_of_a_rendered_page() {
        let database = Database::in_memory();
        let entities: Vec<_> = (0..301)
            .map(|id| entity(&id.to_string(), "Track"))
            .collect();
        bootstrap(&database, "owner", 5, &entities[..300]);
        let answer = |rendering| {
            let saved = database
                .saved_bootstrap("a", "owner", rendering)
                .unwrap()
                .unwrap();
            serde_json::from_str::<Value>(&saved.body).unwrap()["data"].clone()
        };
        assert_eq!(answer(true), answer(false));

        bootstrap(&database, "owner", 6, &entities);
        assert_eq!(answer(false)["entities"].as_array().unwrap().len(), 301);
        assert_eq!(answer(true)["entities"], json!([]));
        assert_eq!(answer(true)["part"]["view"], "none");
        assert_eq!(answer(true)["revision"], 6);
    }
}

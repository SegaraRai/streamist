//! Each profile's library as the server last described it, kept from the answers that pass
//! through the host, so that pages can be rendered without a connection.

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

/// A saved answer of `GET /api/bootstrap`.
#[derive(Debug, PartialEq, Eq)]
pub struct SavedBootstrap {
    /// The `x-streamist-session` header.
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
    /// Keeps the answer of `GET /api/bootstrap`.
    pub fn save_bootstrap(
        &self,
        account: &str,
        profile: &str,
        session: &str,
        profile_id: Option<&str>,
        body: &[u8],
    ) -> Result<()> {
        let Answer { data } = serde_json::from_slice::<Answer<Bootstrap>>(body)?;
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

    /// Applies the answer of `GET /api/library/sync?after={after}`. Changes that do not follow
    /// the saved revision are left out; the next bootstrap brings them.
    pub fn save_changes(
        &self,
        account: &str,
        profile: &str,
        after: i64,
        body: &[u8],
    ) -> Result<()> {
        let Answer { data } = serde_json::from_slice::<Answer<Changes>>(body)?;
        if !data.changed {
            return Ok(());
        }
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let revision: Option<i64> = transaction
            .query_row(
                "SELECT revision FROM library WHERE account = ?1 AND profile = ?2",
                [account, profile],
                |row| row.get(0),
            )
            .optional()?;
        let whole = data.mode == "snapshot";
        if revision.is_none_or(|revision| !whole && revision != after) {
            return Ok(());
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
        Ok(transaction.commit()?)
    }

    pub fn saved_bootstrap(&self, account: &str, profile: &str) -> Result<Option<SavedBootstrap>> {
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
        let body = json!({ "ok": true, "data": { "revision": revision, "entities": entities } });
        database
            .save_bootstrap(
                "a",
                profile,
                "session",
                Some("p"),
                body.to_string().as_bytes(),
            )
            .unwrap();
    }

    fn changes(database: &Database, after: i64, mode: &str, entities: &[Value], deleted: &[&str]) {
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
            .unwrap();
    }

    fn saved(database: &Database, profile: &str) -> Value {
        let saved = database.saved_bootstrap("a", profile).unwrap().unwrap();
        assert_eq!(saved.session, "session");
        assert_eq!(saved.profile_id.as_deref(), Some("p"));
        serde_json::from_str::<Value>(&saved.body).unwrap()["data"].clone()
    }

    #[test]
    fn keeps_the_library_in_step_with_the_answers_that_pass() {
        let database = Database::in_memory();
        assert_eq!(database.saved_bootstrap("a", "owner").unwrap(), None);
        // Changes to a library that was never read say nothing about the rest of it.
        changes(&database, 4, "snapshot", &[entity("1", "One")], &[]);
        assert_eq!(database.saved_bootstrap("a", "owner").unwrap(), None);

        bootstrap(
            &database,
            "owner",
            5,
            &[entity("1", "One"), entity("2", "Two")],
        );
        bootstrap(&database, "kids", 5, &[entity("1", "One")]);
        changes(
            &database,
            5,
            "delta",
            &[entity("1", "Uno"), entity("3", "Three")],
            &["2"],
        );
        let current =
            json!({ "revision": 6, "entities": [entity("1", "Uno"), entity("3", "Three")] });
        assert_eq!(saved(&database, "owner"), current);
        assert_eq!(saved(&database, "kids")["revision"], 5);

        // A gap cannot be filled from a delta, but a whole library replaces whatever is there.
        changes(&database, 8, "delta", &[entity("4", "Four")], &[]);
        assert_eq!(saved(&database, "owner"), current);
        changes(&database, 8, "snapshot", &[entity("4", "Four")], &[]);
        assert_eq!(
            saved(&database, "owner"),
            json!({ "revision": 9, "entities": [entity("4", "Four")] })
        );
    }
}

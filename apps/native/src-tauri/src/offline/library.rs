//! Copies of the library that each profile sees, from which the host answers pages and playback.

use rusqlite::{OptionalExtension, Transaction, params};
use serde::Deserialize;
use serde_json::value::RawValue;
use streamist_library::{Request, Store, answer, page, unpack_ids};

use super::database::Database;

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error(transparent)]
    Database(#[from] rusqlite::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Library(#[from] streamist_library::Error),
    #[error("the server answered with IDs that do not fit the request")]
    Ids,
}

type Result<T> = std::result::Result<T, LibraryError>;

#[derive(Deserialize)]
struct Answer<T> {
    data: T,
}

/// How far a copy has got; the parameters of `GET /library/changes`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Position {
    pub name: String,
    pub cursor: i64,
    pub revision: i64,
    pub seen: String,
}

/// `LibraryChanges` of `packages/core`.
#[derive(Deserialize)]
pub struct Step {
    copy: String,
    restart: bool,
    cursor: i64,
    pub revision: i64,
    pub more: bool,
    entities: Vec<Box<RawValue>>,
    deleted: Vec<String>,
    visible: Option<Visible>,
}

#[derive(Deserialize)]
struct Visible {
    seen: String,
    ids: Option<String>,
    changed: Vec<String>,
}

impl Step {
    pub fn parse(body: &[u8]) -> Result<Self> {
        Ok(serde_json::from_slice::<Answer<Self>>(body)?.data)
    }

    /// How far the copy is once it took this step over.
    pub fn position(&self, before: &Position) -> Position {
        Position {
            name: self.copy.clone(),
            cursor: self.cursor,
            revision: self.revision,
            seen: match &self.visible {
                Some(visible) => visible.seen.clone(),
                None => before.seen.clone(),
            },
        }
    }
}

/// The answer to `POST /library/entities`.
#[derive(Deserialize)]
struct Entities {
    revision: i64,
    entities: Vec<Box<RawValue>>,
    /// The first ID that is not answered.
    next: Option<String>,
}

#[derive(Deserialize)]
struct Pending {
    entities: Vec<Box<RawValue>>,
    deleted: Vec<String>,
}

fn texts(entities: &[Box<RawValue>]) -> impl Iterator<Item = &str> {
    entities.iter().map(|entity| entity.get())
}

/// Cached `GET /api/bootstrap` response payload and metadata.
#[derive(Debug, PartialEq, Eq)]
pub struct SavedPage {
    /// Stored session and profiles JSON.
    pub session: String,
    /// The `x-streamist-profile-id` header.
    pub profile_id: Option<String>,
    /// The library, as far as the page shows it.
    pub library: String,
}

/// Returns the number of a copy, making it if there is none.
fn copy_of(transaction: &Transaction<'_>, account: &str, profile: &str) -> rusqlite::Result<i64> {
    transaction
        .prepare_cached(
            "INSERT INTO copy (account, profile) VALUES (?1, ?2)
             ON CONFLICT DO UPDATE SET account = account RETURNING n",
        )?
        .query_row([account, profile], |row| row.get(0))
}

/// Deletes the copies of an account.
pub(super) fn forget(transaction: &Transaction<'_>, account: &str) -> rusqlite::Result<()> {
    let copies = transaction
        .prepare("DELETE FROM copy WHERE account = ?1 RETURNING n")?
        .query_map([account], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;
    for copy in copies {
        Store::new(transaction, copy)
            .clear()
            .map_err(|error| match error {
                streamist_library::Error::Database(error) => error,
                streamist_library::Error::Json(error) => {
                    rusqlite::Error::ToSqlConversionFailure(Box::new(error))
                }
            })?;
    }
    Ok(())
}

impl Database {
    /// Keeps the session and profiles that came with a page, to render pages offline.
    pub fn save_session(&self, account: &str, profile: &str, body: &[u8]) -> Result<()> {
        #[derive(Deserialize)]
        struct Aggregate {
            session: serde_json::Value,
            profiles: serde_json::Value,
        }
        let Answer { data } = serde_json::from_slice::<Answer<Aggregate>>(body)?;
        let profile_id = data.profiles["activeProfileId"].as_str();
        let session = serde_json::json!({
            "session": data.session,
            "profiles": data.profiles,
        });
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let copy = copy_of(&transaction, account, profile)?;
        transaction.execute(
            "UPDATE copy SET session = ?2, profile_id = ?3 WHERE n = ?1",
            params![copy, session.to_string(), profile_id],
        )?;
        Ok(transaction.commit()?)
    }

    pub fn position(&self, account: &str, profile: &str) -> Result<Position> {
        Ok(self
            .lock()
            .prepare_cached(
                "SELECT name, cursor, revision, seen FROM copy WHERE account = ?1 AND profile = ?2",
            )?
            .query_row([account, profile], |row| {
                Ok(Position {
                    name: row.get(0)?,
                    cursor: row.get(1)?,
                    revision: row.get(2)?,
                    seen: row.get(3)?,
                })
            })
            .optional()?
            .unwrap_or_default())
    }

    /// Takes over a step. Returns the IDs of entities to read before `finish`, which only managed
    /// profiles have to.
    pub fn apply(&self, account: &str, profile: &str, step: &Step) -> Result<Vec<String>> {
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let copy = copy_of(&transaction, account, profile)?;
        let store = Store::new(&transaction, copy);
        if step.restart {
            store.clear()?;
            transaction.execute(
                "UPDATE copy SET ready = 0, name = ?2, cursor = 0, revision = 0, seen = ''
                 WHERE n = ?1",
                params![copy, step.copy],
            )?;
        }
        store.apply(
            texts(&step.entities),
            step.deleted.iter().map(String::as_str),
        )?;
        let mut wanted = Vec::new();
        if let Some(visible) = &step.visible {
            wanted.clone_from(&visible.changed);
            if let Some(ids) = &visible.ids {
                let ids = unpack_ids(ids).ok_or(LibraryError::Ids)?;
                let (missing, gone) = store.compare(&ids)?;
                store.apply([], gone.iter().map(String::as_str))?;
                wanted.extend(missing);
                wanted.sort_unstable();
                wanted.dedup();
            }
        }
        transaction.commit()?;
        Ok(wanted)
    }

    /// Takes over entities that a step asked for. Returns the revision they are of, and how many of the
    /// IDs were answered: long playlists take several requests.
    pub fn apply_entities(
        &self,
        account: &str,
        profile: &str,
        asked: &[String],
        body: &[u8],
    ) -> Result<(i64, usize)> {
        let Answer { data } = serde_json::from_slice::<Answer<Entities>>(body)?;
        let answered = match &data.next {
            // Some have to be answered, or asking would not end.
            Some(next) => asked
                .iter()
                .position(|id| id == next)
                .filter(|&answered| answered > 0)
                .ok_or(LibraryError::Ids)?,
            None => asked.len(),
        };
        let asked = &asked[..answered];
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        let copy = copy_of(&transaction, account, profile)?;
        // Those that are not in the answer are not shown, such as images without renditions.
        Store::new(&transaction, copy)
            .apply(texts(&data.entities), asked.iter().map(String::as_str))?;
        transaction.commit()?;
        Ok((data.revision, answered))
    }

    /// Notes how far a step took the copy.
    pub fn finish(&self, account: &str, profile: &str, step: &Step) -> Result<()> {
        self.lock().execute(
            "UPDATE copy SET cursor = ?3, seen = COALESCE(?4, seen),
               revision = IIF(?6, revision, ?5), ready = IIF(?6, ready, 1)
             WHERE account = ?1 AND profile = ?2",
            params![
                account,
                profile,
                step.cursor,
                step.visible.as_ref().map(|visible| &visible.seen),
                step.revision,
                step.more,
            ],
        )?;
        Ok(())
    }

    /// Has the next sync copy the library from the start.
    pub fn copy_again(&self, account: &str, profile: &str) -> Result<()> {
        self.lock().execute(
            "UPDATE copy SET name = '' WHERE account = ?1 AND profile = ?2",
            [account, profile],
        )?;
        Ok(())
    }

    /// Returns the revision of a copy that can answer, or `None` while there is none.
    pub fn library_revision(&self, account: &str, profile: &str) -> Result<Option<i64>> {
        Ok(self.ready(account, profile)?.map(|(_, revision)| revision))
    }

    fn ready(&self, account: &str, profile: &str) -> Result<Option<(i64, i64)>> {
        Ok(self
            .read()
            .prepare_cached(
                "SELECT n, revision FROM copy WHERE account = ?1 AND profile = ?2 AND ready",
            )?
            .query_row([account, profile], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?)
    }

    /// Answers a request, or returns `None` if the copy cannot.
    pub fn answer(
        &self,
        account: &str,
        profile: &str,
        request: &Request,
    ) -> Result<Option<String>> {
        let Some((copy, revision)) = self.ready(account, profile)? else {
            return Ok(None);
        };
        let connection = if matches!(request, Request::Stored { .. }) {
            self.lock()
        } else {
            self.read()
        };
        Ok(Some(answer(
            &connection,
            &self.artist_counts,
            copy,
            revision,
            request,
        )?))
    }

    /// Shows what edits that wait to be sent make of entities. Returns whether the copy can.
    pub fn set_pending(&self, account: &str, profile: &str, body: &[u8]) -> Result<bool> {
        let pending: Pending = serde_json::from_slice(body)?;
        let Some((copy, _)) = self.ready(account, profile)? else {
            return Ok(false);
        };
        let mut connection = self.lock();
        let transaction = connection.transaction()?;
        Store::new(&transaction, copy).set_pending(
            texts(&pending.entities),
            pending.deleted.iter().map(String::as_str),
        )?;
        transaction.commit()?;
        Ok(true)
    }

    /// Returns what a page needs to be rendered offline.
    pub fn saved_page(
        &self,
        account: &str,
        profile: &str,
        view: &str,
        query: &str,
    ) -> Result<Option<SavedPage>> {
        let Some((copy, revision)) = self.ready(account, profile)? else {
            return Ok(None);
        };
        let connection = self.read();
        let (session, profile_id): (Option<String>, Option<String>) = connection
            .prepare_cached("SELECT session, profile_id FROM copy WHERE n = ?1")?
            .query_row([copy], |row| Ok((row.get(0)?, row.get(1)?)))?;
        let Some(session) = session else {
            return Ok(None);
        };
        Ok(Some(SavedPage {
            session,
            profile_id,
            library: page(
                &connection,
                &self.artist_counts,
                copy,
                revision,
                view,
                query,
            )?,
        }))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    const ONE: &str = "0298ad68-0e00-7000-8000-000000000001";
    const TWO: &str = "0298ad68-0e00-7000-8000-000000000002";

    fn tag(id: &str, name: &str) -> Value {
        json!({ "entityType": "tag", "id": id, "name": name })
    }

    fn step(value: &Value) -> Step {
        let mut data = json!({
            "copy": "1:a", "restart": false, "cursor": 1, "revision": 1, "more": false,
            "entities": [], "deleted": [], "visible": null,
        });
        for (name, value) in value.as_object().unwrap() {
            data[name] = value.clone();
        }
        Step::parse(json!({ "ok": true, "data": data }).to_string().as_bytes()).unwrap()
    }

    fn names(database: &Database, profile: &str) -> Option<Vec<String>> {
        let request = Request::Part {
            view: "settings".into(),
            query: String::new(),
        };
        let answered = database.answer("a", profile, &request).unwrap()?;
        let answered: Value = serde_json::from_str(&answered).unwrap();
        let entities = answered["data"]["entities"].as_array().unwrap().iter();
        Some(
            entities
                .map(|entity| entity["name"].as_str().unwrap().to_owned())
                .collect(),
        )
    }

    #[test]
    fn answers_once_all_of_the_library_is_here() {
        let database = Database::in_memory();
        let first = step(&json!({
            "restart": true, "more": true, "entities": [tag(ONE, "One")],
        }));
        assert!(database.apply("a", "owner", &first).unwrap().is_empty());
        database.finish("a", "owner", &first).unwrap();
        assert_eq!(names(&database, "owner"), None);
        assert_eq!(database.position("a", "owner").unwrap().cursor, 1);

        let last = step(&json!({ "cursor": 2, "revision": 5, "entities": [tag(TWO, "Two")] }));
        database.apply("a", "owner", &last).unwrap();
        database.finish("a", "owner", &last).unwrap();
        assert_eq!(names(&database, "owner").unwrap(), ["One", "Two"]);
        assert_eq!(database.library_revision("a", "owner").unwrap(), Some(5));
        assert_eq!(names(&database, "other"), None);

        // Another library took the place of this one, or it is to be copied again.
        database.copy_again("a", "owner").unwrap();
        assert_eq!(database.position("a", "owner").unwrap().name, "");
        assert!(names(&database, "owner").is_some());
        let other = step(&json!({ "copy": "1:b", "restart": true, "more": true }));
        database.apply("a", "owner", &other).unwrap();
        database.finish("a", "owner", &other).unwrap();
        assert_eq!(names(&database, "owner"), None);
        assert_eq!(database.position("a", "owner").unwrap().name, "1:b");

        database.forget_account("a").unwrap();
        assert_eq!(
            database.position("a", "owner").unwrap(),
            Position::default()
        );
    }

    #[test]
    fn follows_what_a_managed_profile_sees() {
        let database = Database::in_memory();
        let visible = |restart: bool, ids: Value, changed: Value| {
            step(&json!({
                "restart": restart,
                "visible": { "seen": "0:x", "ids": ids, "changed": changed },
            }))
        };
        // The bytes of ONE and TWO.
        let both = "ApitaA4AcACAAAAAAAAAAQKYrWgOAHAAgAAAAAAAAAI=";
        let first = visible(true, json!(both), json!([]));
        assert_eq!(database.apply("a", "kids", &first).unwrap(), [ONE, TWO]);
        let answer = |entities: Value| {
            json!({ "ok": true, "data": { "revision": 1, "entities": entities } }).to_string()
        };
        let asked = [ONE.to_owned(), TWO.to_owned()];
        let entities = answer(json!([tag(ONE, "One"), tag(TWO, "Two")]));
        database
            .apply_entities("a", "kids", &asked, entities.as_bytes())
            .unwrap();
        database.finish("a", "kids", &first).unwrap();
        assert_eq!(names(&database, "kids").unwrap(), ["One", "Two"]);
        assert_eq!(database.position("a", "kids").unwrap().seen, "0:x");

        let same = visible(false, Value::Null, json!([TWO]));
        assert_eq!(database.apply("a", "kids", &same).unwrap(), [TWO]);
        database
            .apply_entities("a", "kids", &asked[1..], answer(json!([])).as_bytes())
            .unwrap();
        assert_eq!(names(&database, "kids").unwrap(), ["One"]);

        let none = visible(false, json!(""), json!([]));
        assert!(database.apply("a", "kids", &none).unwrap().is_empty());
        assert!(names(&database, "kids").unwrap().is_empty());
    }

    #[test]
    fn renders_pages_with_the_last_session() {
        let database = Database::in_memory();
        let body = json!({ "ok": true, "data": {
            "session": { "revision": 3 },
            "profiles": { "activeProfileId": "p", "profiles": [] },
            "library": { "revision": 3, "entities": [], "part": {} },
        } });
        database
            .save_session("a", "owner", body.to_string().as_bytes())
            .unwrap();
        let saved = || database.saved_page("a", "owner", "settings", "").unwrap();
        assert_eq!(saved(), None);

        let all = step(&json!({ "restart": true, "entities": [tag(ONE, "One")] }));
        database.apply("a", "owner", &all).unwrap();
        database.finish("a", "owner", &all).unwrap();
        let page = saved().unwrap();
        assert_eq!(page.profile_id.as_deref(), Some("p"));
        assert!(page.session.starts_with('{'));
        let library: Value = serde_json::from_str(&page.library).unwrap();
        assert_eq!(library["revision"], 1);
        assert_eq!(library["entities"][0]["name"], "One");
        assert_eq!(library["part"]["view"], "settings");
    }
}

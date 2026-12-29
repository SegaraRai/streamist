//! Incrementally syncs the local library replica with the server.

use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};

use tauri::http::{HeaderMap, Method, StatusCode};

use crate::{
    auth::{AuthError, accounts::Scope},
    playback,
};

use super::{
    Offline, OfflineError,
    library::{LibraryError, Position, Step},
};

/// Maximum number of entity IDs accepted by `ReadEntitiesRequestSchema`.
const ENTITIES: usize = 1_000;

/// Maximum retry attempts when the library revision changes mid-sync for a managed profile.
const ATTEMPTS: usize = 5;

#[derive(Debug, thiserror::Error)]
pub enum SyncError {
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error(transparent)]
    Library(#[from] LibraryError),
    #[error(transparent)]
    Offline(#[from] OfflineError),
    /// Error response from the server to forward to the caller.
    #[error("server returned status {0}")]
    Refused(StatusCode, Vec<u8>),
    #[error("library revision changed repeatedly during sync")]
    Busy,
    #[error("background sync task failed: {0}")]
    Task(#[from] tauri::Error),
}

type Result<T> = std::result::Result<T, SyncError>;

type Turns = Mutex<HashMap<(String, String), Arc<tokio::sync::Mutex<()>>>>;

/// Per-(account, profile) mutexes serializing sync writes so waiting callers only catch up on remaining deltas.
static TURNS: LazyLock<Turns> = LazyLock::new(Turns::default);

/// Returns `true` if a sync is currently running for this profile, allowing fire-and-forget callers to skip waiting.
pub fn is_running(account: &str, profile: &str) -> bool {
    turn(account, profile).try_lock().is_err()
}

fn turn(account: &str, profile: &str) -> Arc<tokio::sync::Mutex<()>> {
    TURNS
        .lock()
        .expect("no holder panics")
        .entry((account.to_owned(), profile.to_owned()))
        .or_default()
        .clone()
}

/// Upstream server interface for library sync requests.
pub trait Server {
    async fn ask(&self, method: &Method, path: &str, body: Vec<u8>) -> Result<Vec<u8>>;
}

impl Server for Scope {
    async fn ask(&self, method: &Method, path: &str, body: Vec<u8>) -> Result<Vec<u8>> {
        let mut headers = HeaderMap::new();
        if !body.is_empty() {
            headers.insert(
                "content-type",
                "application/json".parse().expect("the value is valid"),
            );
        }
        loop {
            let (status, answered, answer) = self
                .api_response(method, path, &headers, body.clone())
                .await?;
            if status.is_success() {
                return Ok(answer);
            }
            // Rate limits are per minute, and an initial sync requires multiple requests.
            let wait = answered
                .get("retry-after")
                .filter(|_| status == StatusCode::TOO_MANY_REQUESTS)
                .and_then(|value| value.to_str().ok()?.parse().ok())
                .filter(|seconds| (1..=60).contains(seconds));
            match wait {
                Some(seconds) => tokio::time::sleep(Duration::from_secs(seconds)).await,
                None => return Err(SyncError::Refused(status, answer)),
            }
        }
    }
}

struct Copy<'a, S> {
    offline: &'a Offline,
    server: &'a S,
    account: &'a str,
    profile: &'a str,
}

impl<S: Server> Copy<'_, S> {
    /// Runs blocking database operations on a dedicated blocking thread.
    async fn write<T: Send + 'static>(
        &self,
        run: impl FnOnce(&Offline, &str, &str) -> std::result::Result<T, LibraryError> + Send + 'static,
    ) -> Result<T> {
        let offline = self.offline.clone();
        let (account, profile) = (self.account.to_owned(), self.profile.to_owned());
        Ok(
            tauri::async_runtime::spawn_blocking(move || run(&offline, &account, &profile))
                .await??,
        )
    }

    async fn step(&self) -> Result<(Position, Arc<Step>)> {
        let position = self
            .write(|offline, account, profile| offline.database.position(account, profile))
            .await?;
        let query: String = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("copy", &position.name)
            .append_pair("cursor", &position.cursor.to_string())
            .append_pair("revision", &position.revision.to_string())
            .append_pair("seen", &position.seen)
            .finish();
        let body = self
            .server
            .ask(
                &Method::GET,
                &format!("/api/library/changes?{query}"),
                Vec::new(),
            )
            .await?;
        let step = Arc::new(Step::parse(&body)?);
        Ok((position, step))
    }

    /// Fetches the entity IDs required by a sync step. Returns `true` if all responses match the step's revision.
    async fn read(&self, step: &Step, wanted: Vec<String>) -> Result<bool> {
        let mut same = true;
        let mut rest = wanted.as_slice();
        while !rest.is_empty() {
            let ids = rest[..rest.len().min(ENTITIES)].to_vec();
            let asked = serde_json::json!({ "ids": ids }).to_string().into_bytes();
            let body = self
                .server
                .ask(&Method::POST, "/api/library/entities", asked)
                .await?;
            let (revision, answered) = self
                .write(move |offline, account, profile| {
                    offline
                        .database
                        .apply_entities(account, profile, &ids, &body)
                })
                .await?;
            same &= revision == step.revision;
            rest = &rest[answered..];
        }
        Ok(same)
    }
}

/// Syncs the local replica to the latest server revision and returns that revision. Until the initial
/// sync completes, requests fall through to the server.
pub async fn sync(
    offline: &Offline,
    server: &impl Server,
    account: &str,
    profile: &str,
) -> Result<i64> {
    let turn = turn(account, profile);
    let _turn = turn.lock().await;
    let copy = Copy {
        offline,
        server,
        account,
        profile,
    };
    let mut attempts = 0;
    let mut changed = false;
    loop {
        let (position, step) = copy.step().await?;
        let applied = step.clone();
        let wanted = copy
            .write(move |offline, account, profile| {
                offline.database.apply(account, profile, &applied)
            })
            .await?;
        if !copy.read(&step, wanted).await? {
            attempts += 1;
            if attempts == ATTEMPTS {
                return Err(SyncError::Busy);
            }
            continue;
        }
        let finished = step.clone();
        copy.write(move |offline, account, profile| {
            offline.database.finish(account, profile, &finished)
        })
        .await?;
        let revision = step.revision;
        changed |= position != step.position(&position);
        if !step.more {
            if changed {
                playback::library_changed(account, profile);
            }
            return Ok(revision);
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};
    use streamist_library::Request;

    use super::*;

    const ONE: &str = "0298ad68-0e00-7000-8000-000000000001";

    /// Mock server that returns queued responses in order and records requested paths.
    struct Script {
        answers: Mutex<Vec<Value>>,
        asked: Mutex<Vec<String>>,
    }

    impl Server for Script {
        async fn ask(&self, method: &Method, path: &str, body: Vec<u8>) -> Result<Vec<u8>> {
            let body = String::from_utf8(body).unwrap();
            self.asked
                .lock()
                .unwrap()
                .push(format!("{method} {path} {body}").trim_end().to_owned());
            let answer = self.answers.lock().unwrap().remove(0);
            Ok(json!({ "ok": true, "data": answer })
                .to_string()
                .into_bytes())
        }
    }

    fn step(more: bool, cursor: i64, revision: i64, entities: Value, visible: Value) -> Value {
        json!({
            "copy": "1:a", "restart": cursor == 1, "cursor": cursor, "revision": revision,
            "more": more, "entities": entities, "deleted": [], "visible": visible,
        })
    }

    fn run(profile: &str, answers: Vec<Value>) -> (Result<i64>, Vec<String>, Option<Value>) {
        tauri::async_runtime::block_on(async {
            let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            std::fs::create_dir_all(&directory).unwrap();
            let accounts = crate::auth::accounts::Accounts::open(
                crate::profile::NativeProfile::test(),
                directory.clone(),
            )
            .unwrap();
            let offline = Offline::open(&directory, accounts, |_, _, _| {}).unwrap();
            let script = Script {
                answers: Mutex::new(answers),
                asked: Mutex::default(),
            };
            let synced = sync(&offline, &script, "a", profile).await;
            let request = Request::Part {
                view: "settings".into(),
                query: String::new(),
                order: None,
            };
            // Reads with a connection of its own, as the app does.
            let shown = offline
                .database
                .answer("a", profile, &request)
                .unwrap()
                .map(|answer| serde_json::from_str::<Value>(&answer).unwrap()["data"].clone());
            drop(offline);
            let _ = std::fs::remove_dir_all(directory);
            (synced, script.asked.into_inner().unwrap(), shown)
        })
    }

    fn tag(id: &str, name: &str) -> Value {
        json!({ "entityType": "tag", "id": id, "name": name })
    }

    #[test]
    fn copies_a_library_step_by_step() {
        let (synced, asked, shown) = run(
            "owner",
            vec![
                step(true, 1, 7, json!([tag("x", "Live")]), Value::Null),
                step(false, 2, 7, json!([tag("y", "Rain")]), Value::Null),
            ],
        );
        assert_eq!(synced.unwrap(), 7);
        assert_eq!(
            asked,
            [
                "GET /api/library/changes?copy=&cursor=0&revision=0&seen=",
                "GET /api/library/changes?copy=1%3Aa&cursor=1&revision=0&seen=",
            ]
        );
        let shown = shown.unwrap();
        assert_eq!(shown["revision"], 7);
        assert_eq!(shown["part"]["tagUsage"].as_object().unwrap().len(), 2);
    }

    #[test]
    fn retries_when_revision_changes_during_managed_profile_sync() {
        let visible = json!({ "seen": "0:s", "ids": "ApitaA4AcACAAAAAAAAAAQ==", "changed": [] });
        let answer = |revision: i64, name: &str| json!({ "revision": revision, "entities": [tag(ONE, name)] });
        let mut changed = visible.clone();
        changed["changed"] = json!([ONE]);
        let (synced, asked, shown) = run(
            "kids",
            vec![
                step(false, 1, 7, json!([]), visible),
                answer(8, "Live"),
                step(false, 2, 8, json!([]), changed),
                answer(8, "Rain"),
            ],
        );
        assert_eq!(synced.unwrap(), 8);
        assert_eq!(
            asked[1],
            format!(r#"POST /api/library/entities {{"ids":["{ONE}"]}}"#)
        );
        assert_eq!(asked.len(), 4);
        assert_eq!(shown.unwrap()["entities"][0]["name"], "Rain");
    }

    #[test]
    fn continues_fetching_from_last_returned_entity_id() {
        const TWO: &str = "0298ad68-0e00-7000-8000-000000000002";
        let visible = json!({
            "seen": "0:s", "changed": [],
            "ids": "ApitaA4AcACAAAAAAAAAAQKYrWgOAHAAgAAAAAAAAAI=",
        });
        let answer = |entity: Value, next: Value| json!({ "revision": 7, "entities": [entity], "next": next });
        let (synced, asked, shown) = run(
            "kids",
            vec![
                step(false, 1, 7, json!([]), visible),
                answer(tag(ONE, "Live"), json!(TWO)),
                answer(tag(TWO, "Rain"), Value::Null),
            ],
        );
        assert_eq!(synced.unwrap(), 7);
        assert_eq!(
            asked[2],
            format!(r#"POST /api/library/entities {{"ids":["{TWO}"]}}"#)
        );
        assert_eq!(shown.unwrap()["entities"].as_array().unwrap().len(), 2);
    }
}

use fetchlet::{FunctionError, Functions};
use serde_json::Value;

use crate::{
    auth::accounts::Accounts,
    closing::Closing,
    offline::{Offline, Opening},
};

use super::super::PlaybackError;

/// Host application interface exposed to the playback session script.
pub trait App: Clone + Send + Sync + 'static {
    /// Executes a native player command.
    fn invoke(
        &self,
        command: String,
        args: Value,
    ) -> impl Future<Output = Result<Value, PlaybackError>> + Send;
    /// Broadcasts a serialized session message to open web pages; returns `true` if any page is open.
    fn publish(&self, message: String) -> bool;
    /// Returns `true` if the session should resume playback headlessly because no page is open.
    fn resumes(&self) -> bool {
        false
    }
}

fn failed(error: impl ToString) -> FunctionError {
    FunctionError::new(error.to_string())
}

/// Registers host bridge functions (`HostBridge` in `runtime/bridge.ts`) callable by the session script.
pub(super) fn functions(
    app: impl App,
    accounts: Accounts,
    offline: Offline,
    closing: Closing,
) -> Functions {
    let pages = app.clone();
    let openings = accounts.clone();
    let database = {
        let offline = offline.clone();
        move || offline.clone()
    };
    macro_rules! database {
        (|$database:ident, $($name:ident: $kind:ty),+| $body:expr) => {{
            let offline = database();
            move |($($name,)+): ($($kind,)+)| {
                let $database = &offline.database;
                $body.map_err(failed)
            }
        }};
    }
    Functions::new()
        .typed("invoke", move |(command, args): (String, Value)| {
            let app = app.clone();
            async move {
                // Spawn on the Tokio runtime so slow player operations do not block the JS worker.
                tauri::async_runtime::spawn(async move { app.invoke(command, args).await })
                    .await
                    .map_err(failed)?
                    .map_err(failed)
            }
        })
        .sync_typed("publish", move |(message,): (String,)| {
            Ok(pages.publish(message))
        })
        .sync_typed(
            "libraryLines",
            database!(|database, account: String, profile: String| {
                database.library_lines(&account, &profile)
            }),
        )
        .sync_typed(
            "trackEntities",
            database!(|database, account: String, profile: String, id: String| {
                database.track_entities(&account, &profile, &id)
            }),
        )
        .sync_typed(
            "savedTrack",
            move |(account, profile, id): (String, String, String)| {
                // Return the canonical server URL; `MediaStore` resolves the offline file transparently.
                Ok(offline
                    .saved(&account, &profile, &id)
                    .zip(accounts.scope(&account, &profile).ok())
                    .map(|(path, scope)| scope.auth.media_source_for_path(&path).to_string()))
            },
        )
        .sync_typed(
            "loadPlayer",
            database!(|database, account: String, profile: String| {
                database.player(&account, &profile)
            }),
        )
        .sync_typed(
            "savePlayer",
            database!(
                |database, account: String, profile: String, player: String| {
                    database.save_player(&account, &profile, &player)
                }
            ),
        )
        .sync_typed("playsWhenClosed", move |(): ()| Ok(closing.stays()))
        .sync_typed("loadOpening", {
            let (offline, accounts) = (database(), openings);
            move |(): ()| {
                let opening = offline.database.opening().map_err(failed)?;
                // Drop persisted opening state if its account has since been signed out.
                Ok(opening
                    .filter(|opening| accounts.scope(&opening.account, &opening.profile).is_ok())
                    .map(|opening| opening.message))
            }
        })
        .sync_typed(
            "saveOpening",
            database!(
                |database, account: String, profile: String, message: String| {
                    database.save_opening(&Opening {
                        account,
                        profile,
                        message,
                    })
                }
            ),
        )
        .sync_typed("forgetOpening", {
            let offline = database();
            move |(): ()| offline.database.forget_opening().map_err(failed)
        })
        .sync_typed(
            "libraryRevision",
            database!(|database, account: String, profile: String| {
                database.library_revision(&account, &profile)
            }),
        )
        .sync_typed(
            "savePlay",
            database!(|database,
                       account: String,
                       profile: String,
                       id: String,
                       play: String,
                       open: bool| {
                database.save_play(&account, &profile, &id, &play, open)
            }),
        )
        .sync_typed(
            "waitingPlays",
            database!(|database, account: String, profile: String, limit: u32| {
                database.waiting_plays(&account, &profile, limit)
            }),
        )
        .sync_typed(
            "removePlays",
            database!(
                |database, account: String, profile: String, ids: Vec<String>| {
                    database.remove_plays(&account, &profile, &ids)
                }
            ),
        )
}

use fetchlet::{FunctionError, Functions};
use serde_json::Value;

use crate::{auth::accounts::Accounts, offline::Offline};

use super::super::PlaybackError;

/// The app around the script, apart from what it keeps.
pub(super) trait App: Clone + Send + Sync + 'static {
    /// Runs a command of the native player.
    fn invoke(
        &self,
        command: String,
        args: Value,
    ) -> impl Future<Output = Result<Value, PlaybackError>> + Send;
    /// Tells the pages.
    fn publish(&self, message: String);
}

fn failed(error: impl ToString) -> FunctionError {
    FunctionError::new(error.to_string())
}

/// What the script may ask of the app: `HostBridge` in `runtime/bridge.ts`.
pub(super) fn functions(app: impl App, accounts: Accounts, offline: Offline) -> Functions {
    let pages = app.clone();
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
                // The script goes on meanwhile: the player may take a while.
                tauri::async_runtime::spawn(async move { app.invoke(command, args).await })
                    .await
                    .map_err(failed)?
                    .map_err(failed)
            }
        })
        .sync_typed("publish", move |(message,): (String,)| {
            pages.publish(message);
            Ok(())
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
                // The media store reads the saved file for it.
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

use fetchlet::{FunctionError, Functions};
use serde_json::Value;

use crate::{
    auth::accounts::Accounts,
    closing::Closing,
    offline::{Offline, Opening},
};

use super::super::PlaybackError;

/// The app around the script, apart from what it keeps.
pub trait App: Clone + Send + Sync + 'static {
    /// Runs a command of the native player.
    fn invoke(
        &self,
        command: String,
        args: Value,
    ) -> impl Future<Output = Result<Value, PlaybackError>> + Send;
    /// Tells the pages, and answers whether there is one.
    fn publish(&self, message: String) -> bool;
    /// Whether the session is to go on by itself, as no page will open it.
    fn resumes(&self) -> bool {
        false
    }
}

fn failed(error: impl ToString) -> FunctionError {
    FunctionError::new(error.to_string())
}

/// What the script may ask of the app: `HostBridge` in `runtime/bridge.ts`.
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
                // The script goes on meanwhile: the player may take a while.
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
        .sync_typed("playsWhenClosed", move |(): ()| Ok(closing.stays()))
        .sync_typed("loadOpening", {
            let (offline, accounts) = (database(), openings);
            move |(): ()| {
                let opening = offline.database.opening().map_err(failed)?;
                // An account may be gone that this was not told of.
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

use std::{sync::Arc, time::Duration};

use axum::Router;
use fetchlet::{
    Call, Error, FetchPolicy, HostServices, Message, OriginRouter, WebSocketAccept,
    WebSocketRequest, WebSocketService, WebSocketTransport, websocket_fn,
};
use fetchlet_http::{Artifact, router_transport};
use fetchlet_net::WebSocketUpgrade;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::mpsc;
use url::Url;

use crate::{
    auth::{accounts::Accounts, server_client},
    backend::Backend,
    closing::Closing,
    logging,
    offline::Offline,
    web::HOST_API_ORIGIN,
};

use super::{
    super::PlaybackError,
    EVENTS,
    functions::{App, functions},
};

/// Tauri event name used to push session updates to web pages.
const PAGE_EVENT: &str = "playback://session";

impl App for AppHandle {
    #[cfg(not(target_os = "android"))]
    async fn invoke(&self, command: String, args: Value) -> Result<Value, PlaybackError> {
        super::super::commands::run(self, &command, args).await
    }

    /// Unused on Android, where the headless media service host invokes commands directly.
    #[cfg(target_os = "android")]
    async fn invoke(&self, command: String, _: Value) -> Result<Value, PlaybackError> {
        Err(PlaybackError::Native(command))
    }

    fn publish(&self, message: String) -> bool {
        self.emit_str(PAGE_EVENT, message).is_ok() && !self.webview_windows().is_empty()
    }
}

/// QuickJS heap limit for the playback session (large libraries require extra memory for sorting).
const HEAP_BYTES: usize = 128 * 1024 * 1024;

/// Delay before restarting the playback session worker after an unexpected crash.
const RESTART_AFTER: Duration = Duration::from_secs(1);

/// Spawns the singleton playback session worker; returns `Ok(false)` if already started.
pub fn start(app: impl App, backend: &Backend) -> Result<bool, String> {
    let artifact = artifact()?;
    let (sender, mut events) = mpsc::unbounded_channel();
    if EVENTS.set(sender).is_err() {
        return Ok(false);
    }
    let Backend {
        accounts,
        offline,
        api,
        closing,
        ..
    } = backend.clone();
    // Close any open plays left over from a previous process crash.
    if let Err(error) = offline.database.end_open_plays() {
        log::warn!("could not end the plays that were cut off: {error}");
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let services = services(&app, &api, &accounts, &offline, &closing);
            match run(&artifact, services, &mut events).await {
                Ok(()) => {
                    return;
                }
                Err(error) => {
                    log::error!("the playback session failed: {error}");
                }
            }
            tokio::time::sleep(RESTART_AFTER).await;
            // Prompt open pages to re-send their `OpenMessage` to the restarted session.
            app.publish(r#"{"type":"restarted"}"#.to_owned());
            if app.resumes() {
                super::resume();
            }
        }
    });
    Ok(true)
}

/// Loads the embedded playback session bundle (`build:windows` or `build:android` of `@streamist/web`).
fn artifact() -> Result<Artifact, String> {
    Artifact::embedded(
        include_bytes!(concat!(
            env!("STREAMIST_WEB_ARTIFACT"),
            "/playback/fetchlet.json"
        )),
        include_str!(concat!(
            env!("STREAMIST_WEB_ARTIFACT"),
            "/playback/server.js"
        )),
        None,
    )
    .map_err(|error| format!("the embedded playback session is invalid: {error}"))
}

/// Builds the `HostServices` (API router, WebSockets, bridge functions, console) exposed to the script.
fn services(
    app: &impl App,
    api: &Router,
    accounts: &Accounts,
    offline: &Offline,
    closing: &Closing,
) -> Result<HostServices, Error> {
    Ok(HostServices::new()
        .outbound(
            OriginRouter::new()
                .internal(HOST_API_ORIGIN, router_transport(api.clone()))?
                .into_service(),
        )
        .websockets(hub_sockets(client()?, accounts.clone())?)
        .functions(
            "HOST",
            functions(
                app.clone(),
                accounts.clone(),
                offline.clone(),
                closing.clone(),
            ),
        )
        .console(|message| logging::console("streamist::playback", message)))
}

/// Spawns the JS worker and forwards incoming session events until the channel closes.
async fn run(
    artifact: &Artifact,
    services: Result<HostServices, Error>,
    events: &mut mpsc::UnboundedReceiver<String>,
) -> Result<(), String> {
    let failed = |error: Error| error.to_string();
    let mut limits = Artifact::default_limits();
    limits.heap_bytes = Some(HEAP_BYTES);
    let script = artifact
        .app_builder()
        .map_err(|error| error.to_string())?
        .limits(limits)
        .host_services(services.map_err(failed)?)
        .spawn(Artifact::default_worker_options())
        .await
        .map_err(failed)?;

    // Long-lived entry call that keeps timers and the hub WebSocket alive for the session's lifetime.
    let mut call = Call::new("run").json(Value::Null);
    let mut channel = call.channel_at("/0", script.limits()).map_err(failed)?;
    let mut running = std::pin::pin!(script.call_with(call));
    loop {
        tokio::select! {
            ended = &mut running => {
                return Err(ended.err().map_or_else(|| "it ended".to_owned(), failed));
            }
            event = events.recv() => {
                let Some(event) = event else {
                    return Ok(());
                };
                tokio::select! {
                    ended = &mut running => {
                        return Err(ended.err().map_or_else(|| "it ended".to_owned(), failed));
                    }
                    sent = channel.send(Message::from(event)) => {
                        if sent.is_err() {
                            return Err("it no longer listens".into());
                        }
                    }
                }
            }
        }
    }
}

/// Restricts outbound WebSocket connections to origins belonging to signed-in accounts. Because
/// fetchlet's `FetchPolicy` is static while accounts change dynamically, target URLs are rewritten
/// through `HOST_API_ORIGIN` and validated against `Accounts::serves` before connecting.
fn hub_sockets(
    client: impl WebSocketTransport,
    accounts: Accounts,
) -> Result<WebSocketService, Error> {
    let client = Arc::new(client);
    let connect = websocket_fn(move |mut request| {
        let (client, accounts) = (client.clone(), accounts.clone());
        async move {
            let target = request
                .url
                .query_pairs()
                .find_map(|(name, value)| (name == "to").then(|| Url::parse(&value).ok())?)
                .filter(|target| accounts.serves(target))
                .ok_or(Error::PermissionDenied)?;
            request.url = target;
            client.connect(request).await
        }
    });
    let own = Url::parse(&HOST_API_ORIGIN.replacen("http", "ws", 1))
        .map_err(|error| Error::Configuration(error.to_string()))?;
    let policy = FetchPolicy::deny_all().allow_origin(HOST_API_ORIGIN)?;
    Ok(WebSocketService::new(connect, policy).rewrite(move |url| {
        let mut address = own.clone();
        address.query_pairs_mut().append_pair("to", url.as_str());
        *url = address;
        Ok(())
    }))
}

/// Creates an HTTP/1.1 WebSocket transport sharing the app's proxy and TLS configuration.
fn client() -> Result<impl WebSocketTransport, Error> {
    let client = server_client()
        // WebSocket `Upgrade` requires HTTP/1.1.
        .and_then(|client| client.http1_only().build())
        .map_err(|error| Error::Configuration(error.to_string()))?;
    Ok(websocket_fn(move |request| {
        connect(client.clone(), request)
    }))
}

async fn connect(
    client: reqwest::Client,
    request: WebSocketRequest,
) -> Result<WebSocketAccept, Error> {
    // Strip the URL from error messages because it contains the auth ticket query parameter.
    let failed = |error: reqwest::Error| Error::Transport(error.without_url().to_string());
    let upgrade = WebSocketUpgrade::new(request)?;
    let response = client
        .get(upgrade.url().clone())
        .headers(upgrade.headers().clone())
        .send()
        .await
        .map_err(failed)?;
    let (status, headers) = (response.status(), response.headers().clone());
    let stream = response.upgrade().await.map_err(failed)?;
    upgrade.accept(status, &headers, stream).await
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use axum::{Json, routing::post};
    use fetchlet::ChannelEvent;
    use serde_json::json;

    use super::*;

    const ORIGIN: &str = "https://streamist.example";
    const DEVICE: &str = "0198ad68-0e00-7000-8000-00000000000d";
    const TRACK: &str = "0198ad68-0e00-7000-8000-00000000000a";

    /// Test harness capturing published page messages and mocking native player commands.
    #[derive(Clone)]
    struct Around {
        said: mpsc::UnboundedSender<Value>,
        player: Arc<Mutex<Value>>,
    }

    impl App for Around {
        async fn invoke(&self, command: String, args: Value) -> Result<Value, PlaybackError> {
            let mut player = self.player.lock().unwrap();
            let sequence = player["sequence"].as_u64().unwrap() + 1;
            player["sequence"] = sequence.into();
            match command.as_str() {
                "playback_load" => {
                    player["source"] = args["media"]["source"].clone();
                    player["item"] = args["media"]["item"].clone();
                }
                "playback_play" => player["playing"] = true.into(),
                "playback_pause" => player["playing"] = false.into(),
                _ => {}
            }
            Ok(player.clone())
        }

        fn publish(&self, message: String) -> bool {
            self.said
                .send(serde_json::from_str(&message).unwrap())
                .is_ok()
        }
    }

    /// Mock playback hub that activates the first device sending a command.
    async fn hub(request: WebSocketRequest) -> Result<WebSocketAccept, Error> {
        assert_eq!(request.url.as_str(), "wss://streamist.example/hub?ticket=1");
        let mut end = request.end;
        tauri::async_runtime::spawn(async move {
            let session = |active: Option<&str>, state: Value| {
                json!({
                    "revision": 1, "generation": 1, "history": [], "lastActiveDeviceId": null,
                    "activeDeviceId": active.map(|_| DEVICE), "activeConnectionId": active,
                    "state": state,
                })
            };
            while let Some(ChannelEvent::Message(Message::Text(text))) = end.recv().await {
                let message: Value = serde_json::from_str(&text).unwrap_or_default();
                let answer = match message["type"].as_str() {
                    Some("hello") => json!({
                        "type": "welcome", "connectionId": "c", "serverTime": 0, "devices": [],
                        "session": session(None, Value::Null),
                    }),
                    Some("command") => json!({
                        "type": "activate", "session": session(Some("c"), Value::Null),
                        "command": message["command"],
                    }),
                    _ => continue,
                };
                let _ = end.send(Message::from(answer.to_string())).await;
            }
        });
        Ok(WebSocketAccept::default())
    }

    /// End-to-end test of the embedded playback bundle with real bridge functions, SQLite database,
    /// and WebSocket policies: sends a play command, activates this device via the mock hub, and
    /// verifies the native player starts playback.
    #[test]
    #[cfg_attr(
        streamist_web_stub,
        ignore = "runs the web build, which the stub replaces"
    )]
    fn plays_what_a_page_asks_for() {
        tauri::async_runtime::block_on(async {
            let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
            let account = crate::auth::accounts::account_id(ORIGIN, "u");
            std::fs::create_dir_all(&directory).unwrap();
            let registry = json!({ "accounts": [{
                "id": account, "origin": ORIGIN, "userId": "u", "displayName": "U",
                "username": "u",
            }] });
            std::fs::write(directory.join("accounts.json"), registry.to_string()).unwrap();
            let accounts =
                Accounts::open(crate::profile::NativeProfile::test(), directory.clone()).unwrap();
            let offline = Offline::open(&directory, accounts.clone(), |_, _, _| {}).unwrap();
            // The host serves this request from the local library replica.
            let library = json!({ "data": { "revision": 1, "next": null, "entities": [{
                    "entityType": "track", "id": TRACK, "albumId": "b", "title": "One",
                    "durationMs": 60_000, "credits": [], "analysis": {}, "tagIds": [],
                    "variants": [{
                        "path": format!("{ORIGIN}/media/audio/one"), "format": "opus",
                        "purpose": "stream", "mediaType": "audio/webm; codecs=opus",
                        "bitrateKbps": 192, "byteSize": 1000,
                    }],
                }],
            } });

            let ticket = json!({ "data": { "url": "wss://streamist.example/hub?ticket=1" } });
            let api = Router::new()
                .route(
                    &format!("/a/{account}/p/owner/api/playback/tickets"),
                    post(async || Json(ticket)),
                )
                .route(
                    &format!("/a/{account}/p/owner/api/library/entities"),
                    post(async || Json(library)),
                );
            let (said, mut heard) = mpsc::unbounded_channel();
            let around = Around {
                said,
                player: Arc::new(Mutex::new(json!({
                    "source": null, "item": null, "positionSeconds": 0, "durationSeconds": 60,
                    "volume": 1, "playing": false, "sequence": 0,
                }))),
            };
            let services = services(
                &around,
                &api,
                &accounts,
                &offline,
                &Closing::open(&directory),
            )
            .unwrap()
            .websockets(hub_sockets(websocket_fn(hub), accounts.clone()).unwrap());
            let (events, mut receiver) = mpsc::unbounded_channel::<String>();
            let session = tauri::async_runtime::spawn(async move {
                run(&artifact().unwrap(), Ok(services), &mut receiver).await
            });
            let say = |message: Value| {
                let event = json!({ "from": "page", "message": message });
                events.send(event.to_string()).unwrap();
            };
            say(json!({
                "type": "open", "account": account, "profile": "owner", "user": { "id": "u" },
                "deviceId": DEVICE, "deviceKind": "windows",
                "settings": {
                    "playbackQuality": "low", "normalization": "off", "gapless": true,
                    "volume": 0.5, "deviceName": "Here",
                },
                "network": { "online": true, "prefetch": 1 },
            }));
            say(json!({ "type": "command", "command": {
                "type": "playTracks", "trackIds": [TRACK], "index": 0, "context": null,
            } }));

            let view = tokio::time::timeout(Duration::from_secs(20), async {
                loop {
                    let message = heard.recv().await.expect("the session goes on");
                    if message["session"]["state"]["playing"] == true {
                        break message;
                    }
                }
            })
            .await
            .expect("it plays");
            assert_eq!(view["connection"], "connected");
            assert_eq!(view["session"]["activeConnectionId"], "host");
            {
                let player = around.player.lock().unwrap();
                assert_eq!(player["playing"], true);
                assert_eq!(player["source"], format!("{ORIGIN}/media/audio/one"));
            }
            assert!(
                offline
                    .database
                    .player(&account, "owner")
                    .unwrap()
                    .is_some_and(|saved| saved.contains(TRACK))
            );

            drop(events);
            assert_eq!(session.await.unwrap(), Ok(()));
            drop(offline);
            let _ = std::fs::remove_dir_all(directory);
        });
    }

    #[test]
    fn connects_only_to_the_servers_of_accounts() {
        let directory = std::env::temp_dir().join(oauth2::CsrfToken::new_random().secret());
        std::fs::create_dir_all(&directory).unwrap();
        let account = crate::auth::accounts::account_id("https://streamist.example:8443", "u");
        let registry = json!({ "accounts": [{
            "id": account, "origin": "https://streamist.example:8443", "userId": "u",
            "displayName": "U", "username": "u",
        }] });
        std::fs::write(directory.join("accounts.json"), registry.to_string()).unwrap();
        let accounts =
            Accounts::open(crate::profile::NativeProfile::test(), directory.clone()).unwrap();
        let serves = |url: &str| accounts.serves(&Url::parse(url).unwrap());
        assert!(serves(
            "wss://streamist.example:8443/api/playback/connect?ticket=1"
        ));
        assert!(!serves("ws://streamist.example:8443/"));
        assert!(!serves("wss://streamist.example/"));
        assert!(!serves("wss://other.example:8443/"));
        let _ = std::fs::remove_dir_all(directory);
    }
}

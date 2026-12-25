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
    offline::Offline,
    web::HOST_API_ORIGIN,
};

use super::{
    super::PlaybackError,
    EVENTS,
    functions::{App, functions},
};

/// The event by which pages hear of the session.
const PAGE_EVENT: &str = "playback://session";

impl App for AppHandle {
    #[cfg(not(target_os = "android"))]
    async fn invoke(&self, command: String, args: Value) -> Result<Value, PlaybackError> {
        super::super::commands::run(self, &command, args).await
    }

    /// The host of the media service runs the commands, which needs no window.
    #[cfg(target_os = "android")]
    async fn invoke(&self, command: String, _: Value) -> Result<Value, PlaybackError> {
        Err(PlaybackError::Native(command))
    }

    fn publish(&self, message: String) -> bool {
        self.emit_str(PAGE_EVENT, message).is_ok() && !self.webview_windows().is_empty()
    }
}

/// The memory of the script. What orders the tracks of a very large library takes some of it.
const HEAP_BYTES: usize = 128 * 1024 * 1024;

/// How long to wait before a script that failed is started again.
const RESTART_AFTER: Duration = Duration::from_secs(1);

/// Runs the session for as long as the app runs. It answers false if it runs already.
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
    // Those that an earlier process left open: nobody plays them any more.
    if let Err(error) = offline.database.end_open_plays() {
        eprintln!("could not end the plays that were cut off: {error}");
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let services = services(&app, &api, &accounts, &offline, &closing);
            match run(&artifact, services, &mut events).await {
                Ok(()) => return,
                Err(error) => eprintln!("the playback session failed: {error}"),
            }
            tokio::time::sleep(RESTART_AFTER).await;
            // The page introduces itself again to the session that starts now.
            app.publish(r#"{"type":"restarted"}"#.to_owned());
            if app.resumes() {
                super::resume();
            }
        }
    });
    Ok(true)
}

/// The embedded build of the script (`vp run --filter @streamist/web build:native`).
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

/// What the script can reach.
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
        .console(|message| eprintln!("[playback {:?}] {}", message.level(), message.text())))
}

/// Starts the script and passes it the events, until the app closes them.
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

    // One call that never returns: its timers and its connection to the hub last as long.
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

/// Lets the script connect to the servers of the accounts, and to nothing else. Which they are
/// changes as accounts come and go, and a policy is fixed, so every address passes it as the
/// app's own, and is looked at before the connection is made.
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

/// Connects as the app does for the API, so that the same proxy and certificates apply.
fn client() -> Result<impl WebSocketTransport, Error> {
    let client = server_client()
        // HTTP/2 has no such upgrade.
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
    // The address has the ticket in it.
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

    /// Pages and a native player that take note of what they hear.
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

    /// The hub of the account: it makes the first device that sends a command the player.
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

    /// The embedded script with the real functions, database and policies: a page asks for a
    /// track, the hub makes this device the player, and the native player plays it.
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
            let library = json!({ "data": {
                "session": {}, "profiles": { "activeProfileId": null },
                "library": { "revision": 1, "entities": [{
                    "entityType": "track", "id": TRACK, "albumId": "b", "title": "One",
                    "durationMs": 60_000, "credits": [], "analysis": {}, "tagIds": [],
                    "variants": [{
                        "path": format!("{ORIGIN}/media/audio/one"), "format": "opus",
                        "purpose": "stream", "mediaType": "audio/webm; codecs=opus",
                        "bitrateKbps": 192, "byteSize": 1000,
                    }],
                }] },
            } });
            offline
                .database
                .save_aggregate(&account, "owner", library.to_string().as_bytes())
                .unwrap();

            let ticket = json!({ "data": { "url": "wss://streamist.example/hub?ticket=1" } });
            let api = Router::new().route(
                &format!("/a/{account}/p/owner/api/playback/tickets"),
                post(async || Json(ticket)),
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
                    "playbackQuality": "auto", "normalization": "off", "gapless": true,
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

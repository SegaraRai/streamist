# Streamist native

The native client is a Tauri 2 shell for Windows and Android. Its frontend is the
Web application itself (`apps/web`), built with `vp build --mode native` into
`apps/web/dist/native` for [fetchlet](https://github.com/SegaraRai/fetchlet).
The host embeds that build and server-renders it in-process with QuickJS; the
window loads it over the `streamist` URI scheme (`http://streamist.localhost`)
without opening a TCP port. Pages live under `/a/{account}/p/{profile}/…`
(`owner` is the account's own library); their `…/api/*` requests are answered by the
host for that account and profile, which attaches the access token. Platform differences are selected by
the `native` import condition (`#platform/*` in `apps/web/package.json`).
Shared display models and playback drivers live in `@streamist/client`.

## Accounts

Enter the HTTPS server origin on the login screen. Use Settings → Switch or add account
to return to the account chooser without signing out. Accounts are identified by the
server origin and authenticated user ID. Each remembers its selected library profile.
The host keeps no current account: every page, API request, image, download and playback
load names its account in its path or arguments, so opening another account or profile
loads a new page in that scope. The app reopens the last account at launch.
Switching stops playback and keeps downloaded tracks. Signing out removes the registration
and clears its local library. Builds predating account selection require a new login
and fresh downloads because the old storage did not identify the server.

## Playback ownership

`AppState` talks to a `PlaybackBackend`. The Web build selects the HTML Audio
implementation, while Tauri selects the native implementation automatically.

- Windows uses `Windows.Media.Playback.MediaPlayer`. This integrates playback,
  metadata, media keys, and System Media Transport Controls with Windows. A
  Win32 Thumbnail Toolbar subclass also exposes play/pause on the taskbar
  thumbnail without involving the WebView.
- Android uses a Kotlin Tauri plugin backed by Media3 `ExoPlayer`,
  `MediaSession`, and `MediaSessionService`. Playback therefore lives in a
  foreground media service instead of the WebView activity. Media3 playback
  resumption persists the last item and position for headset/system controls;
  signed streaming URLs are resumed only inside their safe lifetime, while
  app-private offline files remain resumable after reboot.

The Rust command names and TypeScript driver form the cross-platform contract.
Do not add platform checks to the shared Svelte components.

## Local commands

```powershell
vp run --filter @streamist/web check
vp run --filter @streamist/native build
cd apps/native
vp run tauri dev
```

`dev` enables the host's `dev` feature: it serves each new build of
`apps/web/dist/native` and reloads the window, so run
`vp run --filter @streamist/web build:native` after a change.

Android development additionally requires JDK 17, Android Studio/SDK 36, and NDK 29.
After installing those prerequisites:

```powershell
cd apps/native
vp run tauri android init
vp run tauri android dev
```

The default configuration is the local `debug` profile. Build mode (`debug` or
`release`) never selects the profile. Both profiles connect to any self-hosted server
the user enters. The complete profiles are:

| Profile    | Config                                 | Display name      | Application ID               | OAuth return           |
| ---------- | -------------------------------------- | ----------------- | ---------------------------- | ---------------------- |
| Production | `src-tauri/tauri.production.conf.json` | `Streamist`       | `app.streamist.player`       | application URI scheme |
| Debug      | default `src-tauri/tauri.conf.json`    | `Streamist Debug` | `app.streamist.player.debug` | application URI scheme |

Tauri merges the selected profile and exposes its typed `plugins.streamist`
configuration to Rust. Do not reintroduce environment inference from Cargo's
debug assertions, compile-time origin variables, generated Manifest edits, or
Gradle application ID suffixes. Only the production profile is signed for release,
in CI with the key of the `release` environment (see
[OPERATIONS.md](../../docs/OPERATIONS.md#native-releases)); the debug profile refuses
any signing key.

Windows release builds produce the optimized executable and unsigned NSIS
installer:

```powershell
vp run tauri:production build --bundles nsis
```

Native sign-in uses Authorization Code + PKCE in the system browser. Windows
returns to an ephemeral loopback listener. Android returns to the application ID followed by `:/oauth/callback`. The release and debug apps register separate schemes. Refresh tokens are stored in
Windows Credential Manager or Android Keystore-backed storage and are never
exposed to the WebView.

Music saved offline belongs to the Rust host (`src-tauri/src/offline`). It keeps
the record in `offline.db` and the files under `offline/` in the application's
private data directory, downloads them in the background while the app runs, and
plays them through a file URI. The same database holds a copy of each profile's
library, with which the app opens without a connection. Pages only choose tracks
(`offline_save`, `offline_remove`, `offline_update`) and show
`offline_snapshot`; `offline://changed` and `offline://failed` tell them when it
changed. Logging out removes the account's record, library and files.

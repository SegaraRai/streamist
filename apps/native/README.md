# Streamist for Windows and Android

The Streamist apps play the music of your own Streamist instance, with the playback, media controls
and offline storage of the operating system.

## Install

Download the app from [GitHub Releases](https://github.com/SegaraRai/streamist/releases):

| Platform    | File                                                                                    |
| ----------- | --------------------------------------------------------------------------------------- |
| Windows x64 | `…-windows-x64-setup.exe` to install, or `…-windows-x64-portable.zip` to unpack and run |
| Android     | `…-android-arm64.apk`, for 64-bit devices with Android 14 or later                      |

The Windows app is not signed yet, so Windows may warn before it opens.

## Update

- **Windows, installed:** the app says when a new version is out. Settings → About Streamist →
  Update now installs it and opens the app again. A newer installer also updates an older version in
  place; there is no need to uninstall it.
- **Windows, portable:** the app says so too. Download the new archive and replace the old one.
- **Android:** the app says so too, and Settings → About Streamist → Update now installs it. Android
  may ask to allow Streamist to install apps. The app closes for the update; open it again after
  that. Installing the newer APK over the old one works as well.

## Use

- **Sign in:** enter your instance's address. Sign-in happens in your browser, with your passkey.
- **Several accounts:** Settings → Switch or add account adds another instance or user and switches
  between them. Each account keeps its music and its profile.
- **Offline:** choose Save offline for a track, an album or a playlist. The app downloads in the
  background, and opens and plays without a connection.
- **Full screen (Windows):** press F11 or Alt+Enter, and again to go back.
- **Converting on your computer (Windows):** Settings can make this computer convert imports instead of
  the server, which takes files longer than four hours too. It goes on the next time you open
  the app.
- **Signing out** removes the account's saved music and library from the device. Your library on the
  server is not touched.

## Development

The apps are a Tauri 2 shell around the web application (`apps/web`), built with
`vp build --mode windows` or `--mode android` into `apps/web/dist/native/{platform}` for
[fetchlet](https://github.com/SegaraRai/fetchlet). The host embeds that build and renders it
in-process with QuickJS; the window loads it over the `streamist` URI scheme
(`http://streamist.localhost`) without opening a TCP port. The import conditions `native`, `windows`
and `android` (`#platform/*` in `apps/web/package.json`) select what differs from the Web or between
the apps. For small platform differences, check the `target` constant from `#platform/target`
instead of inspecting the user agent. How sign-in and offline storage work is in
[Architecture](../../docs/ARCHITECTURE.md).

### Run and build

```powershell
vp run @streamist/native#build
vp run @streamist/native#tauri:dev
```

`tauri:dev` serves each new build of `apps/web/dist/native/windows` and reloads the window, so run
`vp run @streamist/web#build:windows` after a change.

The same task builds the player, which the host runs without a page, into
`apps/web/dist/native/{platform}/playback`; see [Playback](../../docs/PLAYBACK.md#in-the-native-apps). It has no
reload: build and start the app again after a change to it.

What the host shows by itself, such as the menu of its icon and the buttons of the taskbar, is listed in
`apps/web/src/lib/i18n/native-words.ts` and translated with the pages, in
`locales/native/{locale}.po`. `vp run fix` compiles it into the JSON files beside, which the host embeds,
so commit those too.

The `lint:native-rust` task (Clippy, which also checks the types) and `test:native-rust` build the
host with `STREAMIST_NATIVE_WEB_STUB=1`, which embeds empty files instead of the web build, so they
need no web build and do not rerun when it changes. `test:native-web` runs the tests that serve the
real pages and run the real player against `apps/web/dist/native/windows`. The crates that only the
host uses, `crates/library` and `crates/search`, have `lint:library-rust` and `test:library-rust`.

Android also needs JDK 17, Android SDK 36 and NDK 29:

```powershell
vp run @streamist/native#tauri android init
vp run @streamist/native#tauri android dev
```

Run `init` again when the minimum Android version in `src-tauri/tauri.conf.json` changes.

The optimized Windows installer, unsigned:

```powershell
vp run @streamist/native#tauri:production build --bundles nsis
```

### Profiles

| Profile    | Config                                 | Display name      | Application ID               |
| ---------- | -------------------------------------- | ----------------- | ---------------------------- |
| Production | `src-tauri/tauri.production.conf.json` | `Streamist`       | `app.streamist.player`       |
| Debug      | `src-tauri/tauri.conf.json` (default)  | `Streamist Debug` | `app.streamist.player.debug` |

The two install side by side, and both connect to any instance. The task chooses the profile
(`tauri` or `tauri:production`); whether Cargo builds for debug or release never does. Tauri exposes
the profile's `plugins.streamist` configuration to Rust. Do not infer the environment from Cargo's
debug assertions, build-time origins, edited manifests, or Gradle suffixes. Only the production
profile is signed, in CI (see [Operations](../../docs/OPERATIONS.md#signing-and-registries)).

### Accounts and scopes

An account is a server origin and a user ID. Pages live under `/a/{account}/p/{profile}/…`, where
`owner` is the account's own library, and the host answers their `…/api/*` requests for that account
and profile, attaching the access token. It keeps no current account: every page, request, image,
download and playback load names its own.

### Playback

- **Windows** uses `Windows.Media.Playback.MediaPlayer`, which integrates metadata, media keys and the
  System Media Transport Controls. A thumbnail toolbar adds play and pause to the taskbar.
  The next track waits in its `MediaPlaybackList`, so Windows goes on into it without a gap.
  `system_controls.rs` decides what the controls do.
  It closes its audio stream with every load and pause, so `windows_output.rs` plays silence meanwhile:
  outputs that fell asleep, such as USB DACs, would swallow the start of the next track.
- **Android** uses a media service written in Kotlin (`crates/tauri-plugin-streamist-playback`) with
  Media3's `ExoPlayer`, `MediaSession` and `MediaSessionService`. `SystemControlsPlayer` is the player
  as the system's controls have it. Playback pauses for calls, other players and unplugged headphones.
  The host and the service reach each other directly (`PlaybackHost.kt`, `src/playback/android`), not
  through Tauri's plugins, which need a window. So music plays on after the app was closed, whose
  process stays for as long as it does and opens a new window when asked. If the process ended too, a
  headset or another media key resumes the last track where it stood: Android starts only the service
  then, which starts the host without Tauri (`src/backend.rs`), and a window that opens later in the
  same process shares it.

Both read streams from the **media store** (`src/media_store`), Android through the native methods of
`MediaFiles.kt`. It looks for a file in the music saved on the device, then among what played
recently (up to 1 GB on Windows and 500 MB on Android, in the app's cache directory), and otherwise
fetches it with the account's access token, which the players never see. A track of up to 32 MB is
fetched whole, one after another, and goes on after a lost connection. It plays before all of it has
arrived: on Android at once, on Windows after the first 256 KB, which Windows insists on.

### Data

- **Windows:** `%LOCALAPPDATA%\{application ID}`. `data` holds the accounts, the library, the saved
  music unless the user chose another folder, and the originals waiting for conversion; `media` and
  `images` are the caches. Nothing goes in `%APPDATA%`, which roaming profiles synchronize.
  `src/data_folder.rs` moves the data of versions up to 0.12 from there.
- **Android:** the app's internal storage.

### Logs

The host logs with the macros of `log`, and `src/logging` keeps what they write along with panics and
the JavaScript console of the pages' server and the player. It keeps `info` and above of Streamist's own
code, and `warn` and above of dependencies.

- **Windows:** `%LOCALAPPDATA%\{application ID}\logs\streamist.log`. At 1 MB it becomes
  `streamist.previous.log`. `tauri:dev` also shows the messages in the terminal.
- **Android:** `adb logcat -s streamist`.

Users may share these logs, so never log tokens, signed URLs or anything else that grants access;
strip the URL of a `reqwest` error with `without_url()`.

### Updates

A released app reads `latest.json` of the latest GitHub Release (`src-tauri/src/update`), whose
address is in `tauri.production.conf.json`; the debug profile has none and never looks. Windows runs
the installer with Tauri's updater. Android hands the package to the system through a Kotlin plugin
(`crates/tauri-plugin-streamist-update`).

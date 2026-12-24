//! The media service of the Android app, written in Kotlin (`android/`). The host reaches it by
//! itself (`apps/native/src-tauri/src/playback/android`), as Tauri's plugins need a window and the
//! service goes on without one. This crate only has Tauri build it into the app.

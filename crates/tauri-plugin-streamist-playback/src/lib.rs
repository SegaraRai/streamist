//! Android playback service plugin, implemented in Kotlin (`android/`). The Rust host invokes it
//! directly via JNI (`apps/native/src-tauri/src/playback/android`) because Tauri plugins require an
//! active window, whereas the media service runs in the background. This crate packages the Kotlin
//! sources into the Tauri Android build.

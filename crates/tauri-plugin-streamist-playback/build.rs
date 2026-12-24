const COMMANDS: &[&str] = &[
    "attach",
    "state",
    "load",
    "play",
    "pause",
    "seek",
    "setVolume",
    "updateMetadata",
    "clear",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}

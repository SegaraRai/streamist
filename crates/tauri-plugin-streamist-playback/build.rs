const COMMANDS: &[&str] = &[
    "state",
    "load",
    "play",
    "pause",
    "seek",
    "setVolume",
    "clear",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}

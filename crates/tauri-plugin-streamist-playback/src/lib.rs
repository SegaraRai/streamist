use tauri::{
    Manager, Runtime,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

#[cfg(target_os = "android")]
use serde::{Serialize, de::DeserializeOwned};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "app.streamist.playback";

pub struct StreamistPlayback<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> StreamistPlayback<R> {
    #[cfg(target_os = "android")]
    pub fn run<T: DeserializeOwned>(
        &self,
        command: &str,
        payload: impl Serialize,
    ) -> Result<T, String> {
        self.0
            .run_mobile_plugin(command, payload)
            .map_err(|error| error.to_string())
    }
}

pub trait StreamistPlaybackExt<R: Runtime> {
    fn streamist_playback(&self) -> &StreamistPlayback<R>;
}

impl<R: Runtime, T: Manager<R>> StreamistPlaybackExt<R> for T {
    fn streamist_playback(&self) -> &StreamistPlayback<R> {
        self.state::<StreamistPlayback<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("streamist-playback")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle =
                    _api.register_android_plugin(PLUGIN_IDENTIFIER, "StreamistPlaybackPlugin")?;
                _app.manage(StreamistPlayback(handle));
            }
            Ok(())
        })
        .build()
}

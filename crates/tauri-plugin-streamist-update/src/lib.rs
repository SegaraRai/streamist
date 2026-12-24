//! Replaces the Android app with a newer package of itself.

use tauri::{
    Manager, Runtime,
    plugin::{Builder, PluginHandle, TauriPlugin},
};

#[cfg(target_os = "android")]
const PLUGIN_IDENTIFIER: &str = "app.streamist.update";

pub struct StreamistUpdate<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> StreamistUpdate<R> {
    /// Whether the user lets this app install packages, after asking for it where it is not allowed.
    #[cfg(target_os = "android")]
    pub async fn allow(&self) -> Result<bool, String> {
        #[derive(serde::Deserialize)]
        struct Answer {
            allowed: bool,
        }

        self.0
            .run_mobile_plugin_async("allow", ())
            .await
            .map(|Answer { allowed }| allowed)
            .map_err(|error| error.to_string())
    }

    /// Installs the package at `path` over this app, which Android ends for it. It returns only
    /// when the app stays: the user declined, or Android refused the package.
    #[cfg(target_os = "android")]
    pub async fn install(&self, path: &std::path::Path) -> Result<(), String> {
        #[derive(serde::Serialize)]
        struct InstallPayload<'a> {
            path: &'a std::path::Path,
        }

        self.0
            .run_mobile_plugin_async("install", InstallPayload { path })
            .await
            .map_err(|error| error.to_string())
    }
}

pub trait StreamistUpdateExt<R: Runtime> {
    fn streamist_update(&self) -> &StreamistUpdate<R>;
}

impl<R: Runtime, T: Manager<R>> StreamistUpdateExt<R> for T {
    fn streamist_update(&self) -> &StreamistUpdate<R> {
        self.state::<StreamistUpdate<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("streamist-update")
        .setup(|_app, _api| {
            #[cfg(target_os = "android")]
            {
                let handle =
                    _api.register_android_plugin(PLUGIN_IDENTIFIER, "StreamistUpdatePlugin")?;
                _app.manage(StreamistUpdate(handle));
            }
            Ok(())
        })
        .build()
}

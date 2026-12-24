#[cfg(target_os = "android")]
mod android_log;
mod auth;
mod close_guard;
#[cfg(target_os = "windows")]
mod conversion;
mod media;
#[cfg_attr(
    not(any(target_os = "windows", target_os = "android")),
    allow(dead_code, unused_imports)
)]
mod media_store;
mod offline;
mod playback;
mod profile;
#[cfg(target_os = "android")]
mod tls;
mod update;
mod web;

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, webview::NewWindowResponse};
use tauri_plugin_opener::OpenerExt;

use auth::accounts::Accounts;
use playback::PlaybackManager;
use profile::NativeProfile;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "android")]
    android_log::install_panic_hook();

    let builder = tauri::Builder::default();
    #[cfg(target_os = "windows")]
    let builder = {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
    };
    #[cfg(target_os = "windows")]
    let builder = builder.on_window_event(close_guard::on_window_event);
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(close_guard::CloseGuard::default())
        .register_asynchronous_uri_scheme_protocol("streamist-media", media::handle)
        .register_asynchronous_uri_scheme_protocol(web::SCHEME.name(), web::handle)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_streamist_playback::init())
        .manage(PlaybackManager::new())
        .setup(|app| {
            let profile = NativeProfile::from_tauri(app.config())
                .map_err(|error| format!("invalid native profile: {error}"))?;
            if update::is_supported(app.config()) {
                app.handle().plugin(update::init())?;
            }
            let auth = Accounts::open(profile, app.path().app_data_dir()?)
                .map_err(|error| format!("native authentication is unavailable: {error}"))?;
            let offline = offline::start(app.handle(), &app.path().app_data_dir()?, auth.clone())
                .map_err(|error| format!("offline storage is unavailable: {error}"))?;
            let media = app.path().app_cache_dir()?.join("media");
            let media = media_store::start(media, auth.clone(), offline.clone())
                .map_err(|error| format!("media storage is unavailable: {error}"))?;
            #[cfg(target_os = "windows")]
            app.manage(
                conversion::start(&app.path().app_data_dir()?, auth.clone())
                    .map_err(|error| format!("conversion storage is unavailable: {error}"))?,
            );
            // The pages are rendered in this process before the window asks for the first one.
            #[cfg_attr(not(feature = "dev"), allow(unused_variables))]
            let webview = tauri::async_runtime::block_on(web::start(
                auth.clone(),
                offline.clone(),
                media.clone(),
            ))?;
            app.manage(auth);
            app.manage(offline);
            #[cfg(target_os = "android")]
            playback::provide_media_files(media.clone());
            app.manage(media);
            auth::install_deep_link_handler(app.handle());
            let mut window = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .cloned()
                .ok_or("the main window is not configured")?;
            window.url = WebviewUrl::CustomProtocol(web::SCHEME.start_url().parse()?);
            let navigations = app.handle().clone();
            let new_windows = app.handle().clone();
            let window = WebviewWindowBuilder::from_config(app.handle(), &window)?
                // Printing, finding in the page and reloading make no sense in an app. Editing
                // keys such as copy and paste stay. Development keeps reload and the inspector.
                .browser_accelerator_keys(cfg!(feature = "dev"))
                .on_navigation(move |url| match web::navigation(url) {
                    web::Navigation::Allow => true,
                    web::Navigation::OpenExternally => {
                        let _ = navigations.opener().open_url(url.as_str(), None::<&str>);
                        false
                    }
                    web::Navigation::Deny => false,
                })
                // The app never opens a second window; a web link asking for one opens in the
                // system browser.
                .on_new_window(move |url, _| {
                    if web::navigation(&url) == web::Navigation::OpenExternally {
                        let _ = new_windows.opener().open_url(url.as_str(), None::<&str>);
                    }
                    NewWindowResponse::Deny
                })
                .on_page_load(|window, page| {
                    if page.event() == tauri::webview::PageLoadEvent::Started {
                        close_guard::on_page_load(&window);
                    }
                })
                .build()?;
            #[cfg(target_os = "windows")]
            {
                playback::install_windows_taskbar_controls(app.handle())?;
                playback::install_windows_media_controls(app.handle())?;
            }
            // The scheme's responses reach the window whole, so the host reloads it on a new build.
            #[cfg(feature = "dev")]
            {
                let window = window.clone();
                let mut reloads = webview.reloads();
                tauri::async_runtime::spawn(async move {
                    while reloads.next().await.is_some() {
                        if let Err(error) = window.reload() {
                            eprintln!("could not reload the window: {error}");
                        }
                    }
                });
            }
            window.show()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            auth::accounts::native_accounts,
            auth::accounts::native_account_open,
            auth::commands::native_auth_status,
            auth::commands::native_auth_login,
            auth::commands::native_auth_complete_redirect,
            auth::commands::native_auth_logout,
            close_guard::close_guard,
            #[cfg(target_os = "windows")]
            conversion::commands::conversion_available,
            #[cfg(target_os = "windows")]
            conversion::commands::conversion_receive,
            #[cfg(target_os = "windows")]
            conversion::commands::conversion_start,
            offline::commands::offline_folder,
            #[cfg(target_os = "windows")]
            offline::commands::offline_folder_choose,
            #[cfg(target_os = "windows")]
            offline::commands::offline_folder_reset,
            offline::commands::offline_snapshot,
            offline::commands::offline_save,
            offline::commands::offline_remove,
            playback::commands::playback_state,
            playback::commands::playback_load,
            playback::commands::playback_play,
            playback::commands::playback_pause,
            playback::commands::playback_seek,
            playback::commands::playback_set_volume,
            playback::commands::playback_set_next,
            playback::commands::playback_prefetch,
            playback::commands::playback_forward_controls,
            playback::commands::playback_update_metadata,
            playback::commands::playback_clear,
            update::commands::update_supported,
            update::commands::update_check,
            update::commands::update_install,
        ])
        .build(tauri::generate_context!())
        .expect("failed to build Streamist")
        .run(|_, event| {
            if let RunEvent::Exit = event {
                web::shutdown();
            }
        });
}

#[cfg(target_os = "android")]
mod android_context;
#[cfg(target_os = "android")]
mod android_log;
mod auth;
mod backend;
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

use tauri::{
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    webview::NewWindowResponse,
};
use tauri_plugin_opener::OpenerExt;

/// The configuration and what the build embeds.
fn context() -> tauri::Context {
    tauri::generate_context!()
}

type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, AppHandle>;

/// Opens a web page in the system's browser. The window asks for it on the main thread, which on
/// Android also has to do it, so nothing waits for it there.
fn open_externally(app: &AppHandle, url: &tauri::Url) {
    let (app, url) = (app.clone(), url.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.opener().open_url(url, None::<&str>);
    });
}

/// Opens the window of the app, as `adjust` leaves it. It is not shown yet.
fn open_window(
    app: &AppHandle,
    adjust: impl FnOnce(Builder<'_>) -> Builder<'_>,
) -> Result<WebviewWindow, Box<dyn std::error::Error>> {
    let mut window = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
        .cloned()
        .ok_or("the main window is not configured")?;
    window.url = WebviewUrl::CustomProtocol(web::SCHEME.start_url().parse()?);
    let navigations = app.clone();
    let new_windows = app.clone();
    let window = WebviewWindowBuilder::from_config(app, &window)?
        // Printing, finding in the page and reloading make no sense in an app. Editing
        // keys such as copy and paste stay. Development keeps reload and the inspector.
        .browser_accelerator_keys(cfg!(feature = "dev"))
        .on_navigation(move |url| match web::navigation(url) {
            web::Navigation::Allow => true,
            web::Navigation::OpenExternally => {
                open_externally(&navigations, url);
                false
            }
            web::Navigation::Deny => false,
        })
        // The app never opens a second window; a web link asking for one opens in the
        // system browser.
        .on_new_window(move |url, _| {
            if web::navigation(&url) == web::Navigation::OpenExternally {
                open_externally(&new_windows, &url);
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|window, page| {
            if page.event() == tauri::webview::PageLoadEvent::Started {
                close_guard::on_page_load(&window);
            }
        });
    Ok(adjust(window).build()?)
}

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
    #[cfg(not(target_os = "android"))]
    let builder = builder.manage(playback::PlaybackManager::new());
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(close_guard::CloseGuard::default())
        .register_asynchronous_uri_scheme_protocol("streamist-media", media::handle)
        .register_asynchronous_uri_scheme_protocol(web::SCHEME.name(), web::handle)
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            if update::is_supported(app.config()) {
                app.handle().plugin(update::init())?;
            }
            offline::tell_pages_of(app.handle());
            let backend = backend::open(
                app.config(),
                &app.path().app_data_dir()?,
                &app.path().app_cache_dir()?,
            )?;
            #[cfg(target_os = "windows")]
            app.manage(
                conversion::start(&app.path().app_data_dir()?, backend.accounts.clone())
                    .map_err(|error| format!("conversion storage is unavailable: {error}"))?,
            );
            // The pages are rendered in this process before the window asks for the first one.
            #[cfg_attr(not(feature = "dev"), allow(unused_variables))]
            let webview = tauri::async_runtime::block_on(web::start(backend.api.clone()))?;
            app.manage(backend.accounts.clone());
            app.manage(backend.offline.clone());
            app.manage(backend.media.clone());
            #[cfg(target_os = "android")]
            playback::start_with_window(app.handle(), &backend)?;
            #[cfg(not(target_os = "android"))]
            playback::session::start(app.handle().clone(), &backend)?;
            auth::install_deep_link_handler(app.handle());
            #[cfg_attr(not(feature = "dev"), allow(unused_variables))]
            let window = open_window(app.handle(), |window| window)?;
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
            playback::session::playback_session,
            update::commands::update_supported,
            update::commands::update_check,
            update::commands::update_install,
        ])
        .build(context())
        .expect("failed to build Streamist")
        .run(|_app, event| match event {
            RunEvent::Exit => web::shutdown(),
            // Music plays on after the user closed the app, whose process then opens a new window.
            #[cfg(target_os = "android")]
            RunEvent::ExitRequested {
                code: None, api, ..
            } => api.prevent_exit(),
            #[cfg(target_os = "android")]
            RunEvent::ActivityRequested { activity_id, .. } => {
                let opened = open_window(_app, |window| window.activity_id(activity_id))
                    .and_then(|window| Ok(window.show()?));
                if let Err(error) = opened {
                    eprintln!("the window could not open again: {error}");
                }
            }
            _ => {}
        });
}

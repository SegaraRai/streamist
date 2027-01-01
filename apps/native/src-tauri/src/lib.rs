#[cfg(target_os = "android")]
mod android_context;
mod auth;
mod backend;
mod closing;
#[cfg(target_os = "windows")]
mod conversion;
#[cfg(target_os = "windows")]
mod data_folder;
mod device_languages;
mod device_name;
mod history;
#[cfg(target_os = "windows")]
mod locale;
mod logging;
mod media;
#[cfg_attr(
    not(any(target_os = "windows", target_os = "android")),
    allow(dead_code, unused_imports)
)]
mod media_store;
mod offline;
mod playback;
mod profile;
#[cfg(target_os = "windows")]
mod proxy;
#[cfg(any(target_os = "android", test))]
mod request_bodies;
mod splash;
#[cfg(target_os = "windows")]
mod title_bar;
#[cfg(target_os = "android")]
mod tls;
mod update;
mod web;

use tauri::{
    AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    webview::NewWindowResponse,
};
use tauri_plugin_opener::OpenerExt;

/// Generates the Tauri application context from configuration and embedded assets.
fn context() -> tauri::Context {
    tauri::generate_context!()
}

type Builder<'a> = WebviewWindowBuilder<'a, tauri::Wry, AppHandle>;

/// Opens `url` in the system browser on a blocking thread so the main/UI thread is not blocked
/// (especially on Android, where launching an intent must not deadlock the caller).
fn open_externally(app: &AppHandle, url: &tauri::Url) {
    let (app, url) = (app.clone(), url.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let _ = app.opener().open_url(url, None::<&str>);
    });
}

/// Creates a hidden application window with the given `label`, customized by `adjust`.
fn open_window(
    app: &AppHandle,
    label: &str,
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
    window.label = label.to_owned();
    window.url = WebviewUrl::CustomProtocol(web::SCHEME.start_url().parse()?);
    let navigations = app.clone();
    let new_windows = app.clone();
    let window = WebviewWindowBuilder::from_config(app, &window)?
        // Disable browser shortcuts (print, find, reload) in production while keeping editing
        // shortcuts (copy/paste); keep reload and DevTools enabled in dev builds.
        .browser_accelerator_keys(cfg!(feature = "dev"))
        .on_navigation(move |url| match web::navigation(url) {
            web::Navigation::Allow => true,
            web::Navigation::OpenExternally => {
                open_externally(&navigations, url);
                false
            }
            web::Navigation::Deny => false,
        })
        // Disallow secondary app windows; open external links in the system browser instead.
        .on_new_window(move |url, _| {
            if web::navigation(&url) == web::Navigation::OpenExternally {
                open_externally(&new_windows, &url);
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|window, page| match page.event() {
            tauri::webview::PageLoadEvent::Started => closing::guard::on_page_load(&window),
            #[cfg(target_os = "windows")]
            tauri::webview::PageLoadEvent::Finished => title_bar::show(window.app_handle()),
            #[cfg(target_os = "android")]
            tauri::webview::PageLoadEvent::Finished => {
                if page.url().path() != "/" {
                    splash::leave(&window);
                }
            }
            #[cfg(not(any(target_os = "windows", target_os = "android")))]
            tauri::webview::PageLoadEvent::Finished => {}
        });
    // Custom client-side title bar.
    #[cfg(target_os = "windows")]
    let window = window
        .decorations(false)
        // Disable Tauri's native drag-drop handler so DOM drag-and-drop events (file imports and
        // playlist reordering) reach the web page directly.
        .disable_drag_drop_handler();
    // Tauri cannot query the system theme here; the Android activity behind the WebView uses a dark background.
    #[cfg(target_os = "android")]
    let window = window.background_color(splash::DARK);
    let window = adjust(window).build()?;
    // Initial background color shown until the splash screen renders; only the web pages can read a user-selected theme.
    #[cfg(target_os = "windows")]
    window.set_background_color(Some(match window.theme()? {
        tauri::Theme::Light => splash::LIGHT,
        _ => splash::DARK,
    }))?;
    Ok(window)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // On Windows the setup does it, which a second instance of the app never reaches.
    #[cfg(not(target_os = "windows"))]
    logging::install();

    let builder = tauri::Builder::default();
    #[cfg(target_os = "windows")]
    let builder = {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            closing::tray::open(app);
        }))
    };
    #[cfg(target_os = "windows")]
    let builder = builder
        .on_window_event(closing::guard::on_window_event)
        .manage(title_bar::TitleBar::default());
    #[cfg(not(target_os = "android"))]
    let builder = builder.manage(playback::PlaybackManager::new());
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(closing::guard::CloseGuard::default())
        .register_asynchronous_uri_scheme_protocol("streamist-media", media::handle)
        .register_asynchronous_uri_scheme_protocol(web::SCHEME.name(), web::handle)
        // Disable the opener plugin's JS click interceptor (pages lack IPC permission for it);
        // `open_window` handles external links via `on_navigation` / `on_new_window` instead.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            #[cfg(target_os = "windows")]
            logging::install(&app.path().app_log_dir()?);
            log::info!("Streamist {} starts", app.package_info().version);
            if update::is_supported(app.config()) {
                app.handle().plugin(update::init())?;
            }
            offline::tell_pages_of(app.handle());
            #[cfg(target_os = "windows")]
            let data = data_folder::open(app.handle())?;
            #[cfg(not(target_os = "windows"))]
            let data = app.path().app_data_dir()?;
            let backend = backend::open(app.config(), &data, &app.path().app_cache_dir()?)?;
            #[cfg(target_os = "windows")]
            app.manage(
                conversion::start(&data, backend.accounts.clone())
                    .map_err(|error| format!("conversion storage is unavailable: {error}"))?,
            );
            // Start the in-process SSR runtime before opening the window.
            #[cfg_attr(not(feature = "dev"), allow(unused_variables))]
            let webview = tauri::async_runtime::block_on(web::start(backend.api.clone()))?;
            app.manage(backend.accounts.clone());
            app.manage(backend.offline.clone());
            app.manage(backend.media.clone());
            app.manage(backend.closing.clone());
            #[cfg(target_os = "android")]
            playback::start_with_window(app.handle(), &backend)?;
            #[cfg(not(target_os = "android"))]
            playback::session::start(app.handle().clone(), &backend)?;
            auth::install_deep_link_handler(app.handle());
            let window = open_window(app.handle(), "main", |window| window)?;
            #[cfg(target_os = "windows")]
            {
                title_bar::install(&window)?;
                playback::install_windows_taskbar_controls(app.handle())?;
                playback::install_windows_media_controls(app.handle())?;
                // Initialize native UI locale from the last opened session before creating the tray icon.
                let opening = backend.offline.database.opening().ok().flatten();
                if let Some(opening) = opening
                    && let Ok(opening) = serde_json::from_str(&opening.message)
                    && let Some(language) = playback::session::language_of(&opening)
                {
                    locale::set(language);
                }
                if let Err(error) = closing::tray::show(app.handle(), backend.closing.stays()) {
                    log::warn!("the notification area has no icon: {error}");
                }
            }
            // Custom-scheme responses are served whole, so reload the window on each dev rebuild.
            #[cfg(feature = "dev")]
            {
                let window = window.clone();
                let mut reloads = webview.reloads();
                tauri::async_runtime::spawn(async move {
                    while reloads.next().await.is_some() {
                        if let Err(error) = window.reload() {
                            log::warn!("could not reload the window: {error}");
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
            closing::commands::closing,
            closing::commands::closing_set,
            closing::guard::close_guard,
            history::history_forget,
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
            #[cfg(target_os = "android")]
            playback::playing_page::playing_page,
            #[cfg(target_os = "android")]
            request_bodies::request_body,
            update::commands::update_supported,
            update::commands::update_check,
            update::commands::update_install,
        ])
        .build(context())
        .expect("failed to build Streamist")
        .run(on_run_event());
}

#[cfg(not(target_os = "android"))]
fn on_run_event() -> impl FnMut(&AppHandle, RunEvent) {
    |_, event| {
        if let RunEvent::Exit = event {
            web::shutdown();
        }
    }
}

/// Keeps the Android process alive after the activity closes so playback continues, creating a new
/// window when the user reopens the app.
#[cfg(target_os = "android")]
fn on_run_event() -> impl FnMut(&AppHandle, RunEvent) {
    let mut opened = 1;
    move |app, event| match event {
        RunEvent::Exit => web::shutdown(),
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        RunEvent::ActivityRequested { activity_id, .. } => {
            // Use a fresh window label because the previous window may still be tearing down.
            opened += 1;
            let window = open_window(app, &format!("main-{opened}"), |window| {
                window.activity_id(activity_id)
            });
            if let Err(error) = window.and_then(|window| Ok(window.show()?)) {
                log::error!("the window could not open again: {error}");
            }
        }
        _ => {}
    }
}

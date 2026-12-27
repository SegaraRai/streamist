#[cfg(target_os = "android")]
mod android_context;
#[cfg(target_os = "android")]
mod android_log;
mod auth;
mod backend;
mod closing;
#[cfg(target_os = "windows")]
mod conversion;
mod device_languages;
mod device_name;
mod history;
#[cfg(target_os = "windows")]
mod locale;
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

/// Opens a window of the app by the name `label`, as `adjust` leaves it. It is not shown yet.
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
        .on_page_load(|window, page| match page.event() {
            tauri::webview::PageLoadEvent::Started => closing::guard::on_page_load(&window),
            #[cfg(target_os = "windows")]
            tauri::webview::PageLoadEvent::Finished => title_bar::show(window.app_handle()),
            #[cfg(not(target_os = "windows"))]
            tauri::webview::PageLoadEvent::Finished => {}
        });
    // The pages draw the title bar.
    #[cfg(target_os = "windows")]
    let window = window
        .decorations(false)
        // Windows gives a window's drops either to the app or to its page, and the pages take them:
        // files to add, and the tracks of a playlist to reorder.
        .disable_drag_drop_handler();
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
        // The plugin's script would take clicks on links to a new window and ask for them through
        // the IPC, which the pages may not use for that. `open_window` opens them instead.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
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
                // A page says the language when it opens, but the icon is there before.
                let opening = backend.offline.database.opening().ok().flatten();
                if let Some(opening) = opening
                    && let Ok(opening) = serde_json::from_str(&opening.message)
                    && let Some(language) = playback::session::language_of(&opening)
                {
                    locale::set(language);
                }
                if let Err(error) = closing::tray::show(app.handle(), backend.closing.stays()) {
                    eprintln!("the notification area has no icon: {error}");
                }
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

/// Music plays on after the user closed the app, so its process stays, and opens a new window when
/// the user comes back.
#[cfg(target_os = "android")]
fn on_run_event() -> impl FnMut(&AppHandle, RunEvent) {
    let mut opened = 1;
    move |app, event| match event {
        RunEvent::Exit => web::shutdown(),
        RunEvent::ExitRequested {
            code: None, api, ..
        } => api.prevent_exit(),
        RunEvent::ActivityRequested { activity_id, .. } => {
            // A label of its own: the window before may still be closing, and what its label names
            // goes with it.
            opened += 1;
            let window = open_window(app, &format!("main-{opened}"), |window| {
                window.activity_id(activity_id)
            });
            if let Err(error) = window.and_then(|window| Ok(window.show()?)) {
                eprintln!("the window could not open again: {error}");
            }
        }
        _ => {}
    }
}

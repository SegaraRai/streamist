//! The icon in the notification area, which is there for as long as the user has closing the window
//! leave the app there. The window is only hidden, so what it does goes on.

use std::sync::Mutex;

use tauri::{
    AppHandle, Manager, Window, Wry,
    menu::{Menu, MenuBuilder, MenuItem, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::{locale, playback::controls};

use super::{Closing, guard};

const ID: &str = "main";

/// The entries to play and to pause, of which the menu has the one that does something now.
#[derive(Clone)]
struct Transport {
    menu: Menu<Wry>,
    play: MenuItem<Wry>,
    pause: MenuItem<Wry>,
    playing: bool,
}

impl Transport {
    /// Where the entry is in the menu: after the one that opens the window, and a line.
    const POSITION: usize = 2;

    fn entries(&self) -> (&MenuItem<Wry>, &MenuItem<Wry>) {
        if self.playing {
            (&self.pause, &self.play)
        } else {
            (&self.play, &self.pause)
        }
    }
}

static TRANSPORT: Mutex<Option<Transport>> = Mutex::new(None);

/// Shows the icon, or takes it away.
pub fn show(app: &AppHandle, shown: bool) -> tauri::Result<()> {
    if !shown {
        app.remove_tray_by_id(ID);
        return Ok(());
    }
    if app.tray_by_id(ID).is_some() {
        return Ok(());
    }
    let mut icon = TrayIconBuilder::with_id(ID)
        .tooltip("Streamist")
        .menu(&menu(app)?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => open(app),
            "play" => controls::play(app),
            "pause" => controls::pause(app),
            "previous" => controls::previous(),
            "next" => controls::next(),
            "quit" => guard::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                open(icon.app_handle());
            }
        });
    if let Some(image) = app.default_window_icon() {
        icon = icon.icon(image.clone());
    }
    icon.build(app)?;
    Ok(())
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let words = locale::words();
    let item = |id: &str, text: &str| MenuItemBuilder::with_id(id, text).build(app);
    let menu = MenuBuilder::new(app)
        .item(&item("open", words.open())?)
        .separator()
        .item(&item("previous", words.previous())?)
        .item(&item("next", words.next())?)
        .separator()
        .item(&item("quit", words.quit())?)
        .build()?;
    let transport = Transport {
        menu: menu.clone(),
        play: item("play", words.play())?,
        pause: item("pause", words.pause())?,
        playing: controls::playing(),
    };
    menu.insert(transport.entries().0, Transport::POSITION)?;
    // The one before may wait for the main thread as it goes, so not while this is locked.
    let before = TRANSPORT
        .lock()
        .expect("no holder panics")
        .replace(transport);
    drop(before);
    Ok(menu)
}

/// Has the menu offer to pause while music plays, and otherwise to play.
pub fn show_playing(app: &AppHandle, playing: bool) {
    if app.tray_by_id(ID).is_none() {
        return;
    }
    let _ = app.run_on_main_thread(move || {
        let changed = TRANSPORT
            .lock()
            .expect("no holder panics")
            .as_mut()
            .filter(|transport| transport.playing != playing)
            .map(|transport| {
                transport.playing = playing;
                transport.clone()
            });
        if let Some(transport) = changed {
            let (offered, other) = transport.entries();
            let _ = transport.menu.remove(other);
            let _ = transport.menu.insert(offered, Transport::POSITION);
        }
    });
}

/// Has the menu speak the user's language, which may have changed.
pub fn translate(app: &AppHandle) {
    if let Some(icon) = app.tray_by_id(ID)
        && let Ok(menu) = menu(app)
    {
        let _ = icon.set_menu(Some(menu));
    }
}

/// Brings the window back, from wherever it is.
pub fn open(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Hides the window if the app stays in the notification area. It answers false if it does not, or
/// if Windows could not show the icon, without which the user could not get the window back.
pub fn take(window: &Window) -> bool {
    let app = window.app_handle();
    let closing = app.state::<Closing>();
    if !closing.stays() || app.tray_by_id(ID).is_none() || window.hide().is_err() {
        return false;
    }
    if closing.first_time() {
        tell(app);
    }
    true
}

/// Says where the app went.
fn tell(app: &AppHandle) {
    use windows::Win32::{
        Foundation::HWND,
        UI::Shell::{NIF_INFO, NIIF_INFO, NIM_MODIFY, NOTIFYICONDATAW, Shell_NotifyIconW},
    };

    /// Copies a text into a field that ends with a zero.
    fn fill(field: &mut [u16], text: &str) {
        let last = field.len() - 1;
        for (target, unit) in field[..last].iter_mut().zip(text.encode_utf16()) {
            *target = unit;
        }
    }

    let Some(icon) = app.tray_by_id(ID) else {
        return;
    };
    let _ = icon.with_inner_tray_icon(|icon| {
        let words = locale::words();
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: HWND(icon.window_handle().cast()),
            uFlags: NIF_INFO,
            dwInfoFlags: NIIF_INFO,
            ..Default::default()
        };
        fill(&mut data.szInfoTitle, words.hidden_title());
        fill(&mut data.szInfo, words.hidden_text());
        // The icon's window has this icon alone, whose number the library counts up and keeps to
        // itself. Windows refuses any other.
        for id in 0..256 {
            data.uID = id;
            // SAFETY: the structure is complete, and its window belongs to this process.
            if unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) }.as_bool() {
                break;
            }
        }
    });
}

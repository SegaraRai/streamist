//! The icon in the notification area, which is there for as long as the user has closing the window
//! leave the app there. The window is only hidden, so what it does goes on.

use tauri::{
    AppHandle, Manager, Window,
    menu::{MenuBuilder, MenuItemBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

use crate::{locale, playback::controls};

use super::{Closing, guard};

const ID: &str = "main";

/// The words of the icon, in the user's language.
struct Words {
    open: &'static str,
    toggle: &'static str,
    previous: &'static str,
    next: &'static str,
    quit: &'static str,
    /// Said once, when the window first goes there.
    here: (&'static str, &'static str),
}

fn words() -> Words {
    if locale::is_japanese() {
        Words {
            open: "Streamistを開く",
            toggle: "再生/一時停止",
            previous: "前へ",
            next: "次へ",
            quit: "終了",
            here: (
                "Streamistは通知領域で動いています",
                "アイコンをクリックすると開きます。終了するには、右クリックして「終了」を選びます。",
            ),
        }
    } else {
        Words {
            open: "Open Streamist",
            toggle: "Play/Pause",
            previous: "Previous",
            next: "Next",
            quit: "Quit",
            here: (
                "Streamist is still running here",
                "Click the icon to open it. To quit, right-click it and choose Quit.",
            ),
        }
    }
}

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
            "toggle" => controls::toggle(app),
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

fn menu(app: &AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let words = words();
    let item = |id: &str, text: &str| MenuItemBuilder::with_id(id, text).build(app);
    MenuBuilder::new(app)
        .item(&item("open", words.open)?)
        .separator()
        .item(&item("toggle", words.toggle)?)
        .item(&item("previous", words.previous)?)
        .item(&item("next", words.next)?)
        .separator()
        .item(&item("quit", words.quit)?)
        .build()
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
        let (title, text) = words().here;
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: HWND(icon.window_handle().cast()),
            uFlags: NIF_INFO,
            dwInfoFlags: NIIF_INFO,
            ..Default::default()
        };
        fill(&mut data.szInfoTitle, title);
        fill(&mut data.szInfo, text);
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

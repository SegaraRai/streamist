//! Custom Windows title bar integration. Web pages render the title bar and mark drag regions
//! with `app-region` (handled by WebView2/Windows).
//!
//! Because HTML caption buttons are inactive under modal dialogs or during page loads—and Windows
//! only shows Snap Layouts over native `HTMAXBUTTON` regions—invisible child windows overlay the
//! minimize, maximize, and close buttons and mirror pointer/window state to `document.documentElement`:
//!
//! ```text
//! data-window-maximized="true" | "false"
//! data-window-fullscreen="true" | "false"
//! data-window-active="true" | "false"
//! data-window-button="" | "{minimize|maximize|close}" | "{…} pressed"
//! ```

use std::{
    cell::Cell,
    sync::{Mutex, Once},
};

use tauri::{AppHandle, Manager, WebviewWindow};
use webview2_com::{
    AcceleratorKeyPressedEventHandler,
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN,
    },
};
use windows::{
    Win32::{
        Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, WPARAM},
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            HiDpi::GetDpiForWindow,
            Input::KeyboardAndMouse::{
                TME_LEAVE, TME_NONCLIENT, TRACKMOUSEEVENT, TrackMouseEvent, VIRTUAL_KEY, VK_F11,
                VK_RETURN, VK_SPACE,
            },
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                CREATESTRUCTW, CreateWindowExW, DefWindowProcW, EnableMenuItem, FindWindowExW,
                GWL_STYLE, GWLP_USERDATA, GetClassNameW, GetClientRect, GetCursorPos, GetParent,
                GetSystemMenu, GetWindowLongPtrW, HTCLOSE, HTMAXBUTTON, HTMINBUTTON, HWND_TOP,
                IsIconic, IsWindowVisible, IsZoomed, KillTimer, MF_BYCOMMAND, MF_ENABLED,
                MF_GRAYED, PostMessageW, RegisterClassExW, SC_CLOSE, SC_KEYMENU, SC_MAXIMIZE,
                SC_MINIMIZE, SC_MOVE, SC_RESTORE, SC_SIZE, SIZE_MINIMIZED, SW_HIDE, SW_SHOWNA,
                SWP_NOACTIVATE, SWP_NOZORDER, SetTimer, SetWindowLongPtrW, SetWindowPos,
                ShowWindow, WA_INACTIVE, WINDOW_EX_STYLE, WM_ACTIVATE, WM_NCCREATE, WM_NCDESTROY,
                WM_NCHITTEST, WM_NCLBUTTONDBLCLK, WM_NCLBUTTONDOWN, WM_NCLBUTTONUP,
                WM_NCMOUSELEAVE, WM_NCMOUSEMOVE, WM_NCRBUTTONDOWN, WM_NCRBUTTONUP, WM_SIZE,
                WM_STYLECHANGED, WM_SYSCOMMAND, WM_TIMER, WNDCLASSEXW, WS_CHILD, WS_CLIPSIBLINGS,
                WS_THICKFRAME, WS_VISIBLE, WindowFromPoint,
            },
        },
    },
    core::{PCWSTR, w},
};

/// Caption button dimensions in CSS pixels (matching `title-bar.css`).
const BUTTON_WIDTH: u32 = 46;
const BUTTON_HEIGHT: u32 = 48;

const BUTTON_CLASS: PCWSTR = w!("STREAMIST_WINDOW_BUTTON");
/// Tauri's top-edge resize border window, which must stay above the caption button overlays in z-order.
const RESIZE_CLASS: PCWSTR = w!("TAURI_DRAG_RESIZE_BORDERS");
const SUBCLASS_ID: usize = 0x5354_5442;

/// Window class used by Windows Snap Layouts popup below the maximize button. Other apps also use
/// this class, so it is only treated as Snap Layouts when the cursor moves directly from the button.
const SNAP_LAYOUTS_CLASS: &str = "Xaml_WindowedPopupClass";
const SNAP_LAYOUTS_TIMER: usize = 1;
const SNAP_LAYOUTS_CHECK_MS: u32 = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Button {
    Minimize,
    Maximize,
    Close,
}

impl Button {
    /// From left to right.
    const ALL: [Self; 3] = [Self::Minimize, Self::Maximize, Self::Close];

    fn name(self) -> &'static str {
        match self {
            Self::Minimize => "minimize",
            Self::Maximize => "maximize",
            Self::Close => "close",
        }
    }

    /// Win32 `WM_NCHITTEST` code for this button (`HTMAXBUTTON` enables Windows Snap Layouts).
    fn hit(self) -> u32 {
        match self {
            Self::Minimize => HTMINBUTTON,
            Self::Maximize => HTMAXBUTTON,
            Self::Close => HTCLOSE,
        }
    }

    /// Corresponding `WM_SYSCOMMAND` value; using `SC_CLOSE` routes through normal close/tray guards.
    fn command(self, maximized: bool) -> u32 {
        match self {
            Self::Minimize => SC_MINIMIZE,
            Self::Maximize if maximized => SC_RESTORE,
            Self::Maximize => SC_MAXIMIZE,
            Self::Close => SC_CLOSE,
        }
    }
}

/// Computes left/right pixel bounds for the three caption buttons in a window of `width` pixels.
fn button_edges(width: i32, dpi: u32) -> [(i32, i32); 3] {
    let from_right = |buttons: u32| width - scaled(buttons * BUTTON_WIDTH, dpi);
    [3, 2, 1].map(|buttons| (from_right(buttons), from_right(buttons - 1)))
}

fn scaled(pixels: u32, dpi: u32) -> i32 {
    ((pixels * dpi + 48) / 96) as i32
}

/// Window chrome state mirrored to the web page's root element.
#[derive(Clone, Debug, PartialEq)]
struct Look {
    maximized: bool,
    /// `true` when fullscreen (caption buttons are hidden).
    fullscreen: bool,
    active: bool,
    /// Hovered caption button and whether the primary mouse button is pressed on it.
    pointed: Option<(Button, bool)>,
}

impl Look {
    /// Generates the JS snippet that updates `document.documentElement.dataset`.
    fn script(&self) -> String {
        let button = match self.pointed {
            None => String::new(),
            Some((button, false)) => button.name().to_owned(),
            Some((button, true)) => format!("{} pressed", button.name()),
        };
        format!(
            "Object.assign(document.documentElement.dataset,{{windowMaximized:\"{}\",\
             windowFullscreen:\"{}\",windowActive:\"{}\",windowButton:\"{button}\"}})",
            self.maximized, self.fullscreen, self.active,
        )
    }
}

/// Shared title-bar state managed on the Tauri app.
pub struct TitleBar(Mutex<Look>);

impl Default for TitleBar {
    fn default() -> Self {
        Self(Mutex::new(Look {
            maximized: false,
            fullscreen: false,
            active: true,
            pointed: None,
        }))
    }
}

/// Updates `TitleBar` state and syncs it to the webview if anything changed.
fn change(app: &AppHandle, change: impl FnOnce(&mut Look)) {
    let changed = {
        let mut look = app
            .state::<TitleBar>()
            .inner()
            .0
            .lock()
            .expect("no holder panics");
        let before = look.clone();
        change(&mut look);
        *look != before
    };
    if changed {
        show(app);
    }
}

/// Pushes current window state attributes to the web page (e.g. after a new document loads).
pub fn show(app: &AppHandle) {
    let app = app.clone();
    // Dispatch asynchronously to avoid re-entering Tauri during Win32 window callbacks; holding
    // the lock until `eval` is queued preserves update ordering.
    tauri::async_runtime::spawn(async move {
        let look = app.state::<TitleBar>();
        let look = look.0.lock().expect("no holder panics");
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.eval(look.script());
        }
    });
}

/// Creates invisible caption button overlay windows, subclasses the frame, and hooks window shortcuts.
pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let parent = HWND(window.hwnd()?.0);
    let app = window.app_handle();
    let instance = register_class()?;
    // SAFETY: the window is alive and belongs to this thread, as do the ones made here. Each gets a
    // box of its own that its procedure frees.
    unsafe {
        let above = FindWindowExW(Some(parent), None, RESIZE_CLASS, PCWSTR::null()).ok();
        let mut buttons = [HWND::default(); 3];
        for (slot, button) in buttons.iter_mut().zip(Button::ALL) {
            let data = Box::new(ButtonWindow {
                app: app.clone(),
                button,
                snap_layouts: Cell::new(None),
            });
            *slot = CreateWindowExW(
                WINDOW_EX_STYLE::default(),
                BUTTON_CLASS,
                PCWSTR::null(),
                WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS,
                0,
                0,
                0,
                0,
                Some(parent),
                None,
                Some(instance),
                Some(Box::into_raw(data).cast()),
            )
            .map_err(setup_error)?;
            SetWindowPos(*slot, above.or(Some(HWND_TOP)), 0, 0, 0, 0, SWP_NOACTIVATE)
                .map_err(setup_error)?;
        }
        let frame = Box::into_raw(Box::new(Frame {
            app: app.clone(),
            buttons,
        }));
        if !SetWindowSubclass(parent, Some(frame_procedure), SUBCLASS_ID, frame as usize).as_bool()
        {
            drop(Box::from_raw(frame));
            return Err(tauri::Error::InvalidWindowHandle);
        }
        (*frame).place(parent);
    }
    take_keys(window)
}

/// Window-level keyboard shortcut action.
#[derive(Debug, PartialEq, Eq)]
enum KeyAction {
    OpenMenu,
    ToggleFullscreen,
}

/// Maps a key-down virtual key code (with `system == true` when Alt is held) to a window action.
fn key_action(code: u32, system: bool) -> Option<KeyAction> {
    let key = VIRTUAL_KEY(u16::try_from(code).ok()?);
    match (key, system) {
        (VK_SPACE, true) => Some(KeyAction::OpenMenu),
        (VK_RETURN, true) | (VK_F11, false) => Some(KeyAction::ToggleFullscreen),
        _ => None,
    }
}

/// Toggles window fullscreen mode asynchronously.
fn toggle_fullscreen(app: &AppHandle) {
    let app = app.clone();
    // Spawn asynchronously so WebView2's accelerator key callback can return immediately.
    tauri::async_runtime::spawn(async move {
        if let Some(window) = app.get_webview_window("main")
            && let Err(error) = window
                .is_fullscreen()
                .and_then(|fullscreen| window.set_fullscreen(!fullscreen))
        {
            log::warn!("the window could not change to or from the full screen: {error}");
        }
    });
}

/// Intercepts Alt+Space (system menu), F11, and Alt+Enter (fullscreen) via WebView2 accelerator
/// events, since WebView2 otherwise consumes keyboard focus even while pages are loading.
fn take_keys(window: &WebviewWindow) -> tauri::Result<()> {
    let parent = window.hwnd()?.0 as isize;
    let app = window.app_handle().clone();
    window.with_webview(move |webview| {
        let pressed = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, key| {
            let Some(key) = key else {
                return Ok(());
            };
            let (mut kind, mut code, mut status) = Default::default();
            // SAFETY: WebView2 calls this with a key that is alive for as long. The window is the
            // one the page is in.
            unsafe {
                key.KeyEventKind(&mut kind)?;
                key.VirtualKey(&mut code)?;
                key.PhysicalKeyStatus(&mut status)?;
                let system = kind == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
                if !system && kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                    return Ok(());
                }
                let Some(action) = key_action(code, system) else {
                    return Ok(());
                };
                key.SetHandled(true)?;
                match action {
                    KeyAction::OpenMenu => PostMessageW(
                        Some(HWND(parent as *mut _)),
                        WM_SYSCOMMAND,
                        WPARAM(SC_KEYMENU as usize),
                        LPARAM(' ' as isize),
                    )?,
                    // Ignore auto-repeated key-down events while held.
                    KeyAction::ToggleFullscreen if !status.WasKeyDown.as_bool() => {
                        toggle_fullscreen(&app);
                    }
                    KeyAction::ToggleFullscreen => {}
                }
            }
            Ok(())
        }));
        // SAFETY: the web view is alive here, and keeps the handler itself.
        if let Err(error) = unsafe {
            webview
                .controller()
                .add_AcceleratorKeyPressed(&pressed, &mut 0)
        } {
            log::warn!("the window does not take its keys: {error}");
        }
    })
}

fn setup_error(error: windows::core::Error) -> tauri::Error {
    tauri::Error::Setup((Box::new(error) as Box<dyn std::error::Error>).into())
}

fn register_class() -> tauri::Result<HINSTANCE> {
    static REGISTERED: Once = Once::new();

    // SAFETY: `GetModuleHandleW(None)` returns the current process module, and `button_procedure` has static lifetime.
    unsafe {
        let instance = HINSTANCE(GetModuleHandleW(None).map_err(setup_error)?.0);
        REGISTERED.call_once(|| {
            // Leaving the background brush null skips painting so the underlying webview remains visible.
            RegisterClassExW(&WNDCLASSEXW {
                cbSize: size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(button_procedure),
                hInstance: instance,
                lpszClassName: BUTTON_CLASS,
                ..Default::default()
            });
        });
        Ok(instance)
    }
}

/// Subclass state for the main window's caption button overlays.
struct Frame {
    app: AppHandle,
    buttons: [HWND; 3],
}

impl Frame {
    /// Repositions or hides caption button overlays and updates the system menu and webview state.
    unsafe fn place(&self, parent: HWND) {
        // SAFETY: the caller has the window, whose children the buttons are.
        let (maximized, fullscreen) = unsafe {
            let mut area = Default::default();
            if GetClientRect(parent, &mut area).is_err() {
                return;
            }
            // Tauri removes `WS_THICKFRAME` only when entering fullscreen.
            let fullscreen = GetWindowLongPtrW(parent, GWL_STYLE) as u32 & WS_THICKFRAME.0 == 0;
            let shown = if fullscreen { SW_HIDE } else { SW_SHOWNA };
            // Hide resize borders in fullscreen so screen edges cannot resize the window.
            if let Ok(edges) = FindWindowExW(Some(parent), None, RESIZE_CLASS, PCWSTR::null()) {
                let _ = ShowWindow(edges, shown);
            }
            let dpi = GetDpiForWindow(parent).max(96);
            for (button, (left, right)) in self.buttons.iter().zip(button_edges(area.right, dpi)) {
                let _ = ShowWindow(*button, shown);
                let _ = SetWindowPos(
                    *button,
                    None,
                    left,
                    0,
                    right - left,
                    scaled(BUTTON_HEIGHT, dpi),
                    SWP_NOACTIVATE | SWP_NOZORDER,
                );
            }
            let maximized = IsZoomed(parent).as_bool();
            // Manually sync system menu items because Windows only updates them for native title bars.
            let menu = GetSystemMenu(parent, false);
            for (command, offered) in menu_items(maximized, fullscreen) {
                let state = if offered { MF_ENABLED } else { MF_GRAYED };
                let _ = EnableMenuItem(menu, command, MF_BYCOMMAND | state);
            }
            (maximized, fullscreen)
        };
        change(&self.app, |look| {
            look.maximized = maximized;
            look.fullscreen = fullscreen;
            if fullscreen {
                // Hiding the buttons does not emit `WM_NCMOUSELEAVE`, so clear hover state explicitly.
                look.pointed = None;
            }
        });
    }
}

/// Returns which system menu commands should be enabled for the current window state.
fn menu_items(maximized: bool, fullscreen: bool) -> [(u32, bool); 4] {
    [
        (SC_RESTORE, maximized && !fullscreen),
        (SC_MOVE, !maximized && !fullscreen),
        (SC_SIZE, !maximized && !fullscreen),
        (SC_MAXIMIZE, !maximized && !fullscreen),
    ]
}

unsafe extern "system" fn frame_procedure(
    parent: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _: usize,
    frame: usize,
) -> LRESULT {
    let frame = frame as *mut Frame;
    // SAFETY: the box lives until the last message, which frees it here.
    unsafe {
        match message {
            WM_SIZE if wparam.0 as u32 != SIZE_MINIMIZED => {
                (*frame).place(parent);
            }
            WM_STYLECHANGED if !IsIconic(parent).as_bool() => {
                (*frame).place(parent);
            }
            WM_ACTIVATE => {
                let active = (wparam.0 & 0xffff) as u32 != WA_INACTIVE;
                change(&(*frame).app, |look| look.active = active);
            }
            WM_NCDESTROY => {
                let _ = RemoveWindowSubclass(parent, Some(frame_procedure), SUBCLASS_ID);
                drop(Box::from_raw(frame));
            }
            _ => {}
        }
        DefSubclassProc(parent, message, wparam, lparam)
    }
}

/// Per-window state for a single invisible caption button overlay.
struct ButtonWindow {
    app: AppHandle,
    button: Button,
    /// Active Snap Layouts popup handle while hovered, keeping the maximize button highlighted
    /// until the popup closes (matching native Windows behavior).
    snap_layouts: Cell<Option<HWND>>,
}

impl ButtonWindow {
    fn is_pressed(&self) -> bool {
        let look = self.app.state::<TitleBar>();
        let look = look.0.lock().expect("no holder panics");
        look.pointed == Some((self.button, true))
    }

    fn point(&self, pressed: bool) {
        change(&self.app, |look| {
            look.pointed = Some((self.button, pressed))
        });
    }

    fn leave(&self) {
        change(&self.app, |look| {
            // Only clear if the cursor has not already moved to an adjacent caption button.
            if look
                .pointed
                .is_some_and(|(button, _)| button == self.button)
            {
                look.pointed = None;
            }
        });
    }
}

/// Returns the Windows Snap Layouts popup handle if the cursor is currently over it.
unsafe fn snap_layouts_under_pointer() -> Option<HWND> {
    let mut pointer = POINT::default();
    let mut class = [0; 64];
    // SAFETY: these only read, and Windows answers for a window that is gone too.
    let (window, length) = unsafe {
        GetCursorPos(&mut pointer).ok()?;
        let window = WindowFromPoint(pointer);
        (window, GetClassNameW(window, &mut class))
    };
    let class = String::from_utf16_lossy(&class[..length as usize]);
    (class == SNAP_LAYOUTS_CLASS).then_some(window)
}

unsafe extern "system" fn button_procedure(
    window: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // SAFETY: the box is there from the first message to the last, which frees it. Everything
    // happens on the thread that made the window.
    unsafe {
        if message == WM_NCCREATE {
            let created = &*(lparam.0 as *const CREATESTRUCTW);
            SetWindowLongPtrW(window, GWLP_USERDATA, created.lpCreateParams as isize);
        }
        let data = GetWindowLongPtrW(window, GWLP_USERDATA) as *mut ButtonWindow;
        if data.is_null() {
            return DefWindowProcW(window, message, wparam, lparam);
        }
        match message {
            WM_NCHITTEST => {
                return LRESULT((*data).button.hit() as isize);
            }
            WM_NCMOUSEMOVE => {
                let _ = TrackMouseEvent(&mut TRACKMOUSEEVENT {
                    cbSize: size_of::<TRACKMOUSEEVENT>() as u32,
                    dwFlags: TME_LEAVE | TME_NONCLIENT,
                    hwndTrack: window,
                    dwHoverTime: 0,
                });
                (*data).snap_layouts.set(None);
                (*data).point((*data).is_pressed());
            }
            WM_NCMOUSELEAVE => {
                let layouts = Some((*data).button)
                    .filter(|button| *button == Button::Maximize)
                    .and_then(|_| snap_layouts_under_pointer());
                (*data).snap_layouts.set(layouts);
                if layouts.is_none() {
                    (*data).leave();
                } else {
                    (*data).point(false);
                    SetTimer(
                        Some(window),
                        SNAP_LAYOUTS_TIMER,
                        SNAP_LAYOUTS_CHECK_MS,
                        None,
                    );
                }
            }
            WM_TIMER if wparam.0 == SNAP_LAYOUTS_TIMER => {
                let layouts = (*data).snap_layouts.get();
                if !layouts.is_some_and(|layouts| IsWindowVisible(layouts).as_bool()) {
                    let _ = KillTimer(Some(window), SNAP_LAYOUTS_TIMER);
                    // Clear hover state if the cursor did not return to the maximize button.
                    if (*data).snap_layouts.take().is_some() {
                        (*data).leave();
                    }
                }
                return LRESULT(0);
            }
            // Swallow default non-client press handling so Windows does not enter its own modal
            // tracking loop or paint native caption buttons.
            WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK => {
                (*data).point(true);
                return LRESULT(0);
            }
            WM_NCLBUTTONUP => {
                if (*data).is_pressed()
                    && let Ok(parent) = GetParent(window)
                {
                    // Clear hover state before dispatching, as minimize/maximize/close moves the
                    // window out from under the cursor without sending `WM_NCMOUSELEAVE`.
                    (*data).leave();
                    let command = (*data).button.command(IsZoomed(parent).as_bool());
                    let _ = PostMessageW(
                        Some(parent),
                        WM_SYSCOMMAND,
                        WPARAM(command as usize),
                        lparam,
                    );
                }
                return LRESULT(0);
            }
            WM_NCRBUTTONDOWN | WM_NCRBUTTONUP => {
                return LRESULT(0);
            }
            WM_NCDESTROY => {
                SetWindowLongPtrW(window, GWLP_USERDATA, 0);
                drop(Box::from_raw(data));
            }
            _ => {}
        }
        DefWindowProcW(window, message, wparam, lparam)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_buttons_fill_the_right_corner_without_gaps() {
        assert_eq!(
            button_edges(1280, 96),
            [(1142, 1188), (1188, 1234), (1234, 1280)]
        );
        // 46 pixels are 57.5 here.
        assert_eq!(
            button_edges(1600, 120),
            [(1427, 1485), (1485, 1542), (1542, 1600)]
        );
        assert_eq!(scaled(BUTTON_HEIGHT, 144), 72);
    }

    #[test]
    fn the_middle_button_maximizes_or_restores() {
        assert_eq!(Button::Maximize.command(false), SC_MAXIMIZE);
        assert_eq!(Button::Maximize.command(true), SC_RESTORE);
        assert_eq!(Button::Close.command(true), SC_CLOSE);
    }

    #[test]
    fn the_menu_offers_what_the_window_can_do() {
        let offered = |maximized, fullscreen| {
            menu_items(maximized, fullscreen)
                .into_iter()
                .filter_map(|(command, offered)| offered.then_some(command))
                .collect::<Vec<_>>()
        };
        assert_eq!(offered(false, false), [SC_MOVE, SC_SIZE, SC_MAXIMIZE]);
        assert_eq!(offered(true, false), [SC_RESTORE]);
        assert!(offered(false, true).is_empty());
        assert!(offered(true, true).is_empty());
    }

    #[test]
    fn keys_change_the_window() {
        let space = u32::from(VK_SPACE.0);
        let enter = u32::from(VK_RETURN.0);
        let f11 = u32::from(VK_F11.0);
        assert_eq!(key_action(space, true), Some(KeyAction::OpenMenu));
        assert_eq!(key_action(enter, true), Some(KeyAction::ToggleFullscreen));
        assert_eq!(key_action(f11, false), Some(KeyAction::ToggleFullscreen));
        // Plain Space and Enter are handled by the web page.
        assert_eq!(key_action(space, false), None);
        assert_eq!(key_action(enter, false), None);
    }

    #[test]
    fn the_page_learns_how_the_window_is() {
        let look = Look {
            maximized: true,
            fullscreen: false,
            active: false,
            pointed: Some((Button::Close, true)),
        };
        assert_eq!(
            look.script(),
            "Object.assign(document.documentElement.dataset,{windowMaximized:\"true\",\
             windowFullscreen:\"false\",windowActive:\"false\",windowButton:\"close pressed\"})"
        );
    }
}

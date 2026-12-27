use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};

use tauri::{AppHandle, Manager};

use crate::locale;

use super::{
    PlaybackManager, session,
    system_controls::{SystemControl, obey},
};

pub(super) const TASKBAR_PLAY_ID: u32 = 0x5350;
pub(super) const TASKBAR_PREVIOUS_ID: u32 = 0x5351;
pub(super) const TASKBAR_NEXT_ID: u32 = 0x5352;
pub(super) const TASKBAR_PAUSE_ID: u32 = 0x5353;
/// Both Play and Pause buttons are registered up front (with one hidden) because Windows taskbar
/// thumbnail toolbars do not allow adding buttons after initial creation.
pub(super) const TASKBAR_BUTTON_IDS: [u32; 4] = [
    TASKBAR_PREVIOUS_ID,
    TASKBAR_PLAY_ID,
    TASKBAR_PAUSE_ID,
    TASKBAR_NEXT_ID,
];
pub(super) const TASKBAR_SUBCLASS_ID: usize = 0x5354_524d;

pub(super) static TASKBAR_HWND: AtomicIsize = AtomicIsize::new(0);
pub(super) static TASKBAR_PLAYING: AtomicBool = AtomicBool::new(false);

pub fn install_windows_taskbar_controls(app: &AppHandle) -> tauri::Result<()> {
    use windows::Win32::{
        Foundation::HWND,
        UI::{Shell::SetWindowSubclass, WindowsAndMessaging::RegisterWindowMessageW},
    };

    let native = app
        .get_webview_window("main")
        .ok_or_else(|| tauri::Error::WindowNotFound)?
        .hwnd()?;
    let hwnd = HWND(native.0);
    TASKBAR_HWND.store(hwnd.0 as isize, Ordering::Release);
    let context = Box::into_raw(Box::new(TaskbarContext {
        app: app.clone(),
        taskbar_created_message: unsafe {
            RegisterWindowMessageW(windows::core::w!("TaskbarButtonCreated"))
        },
    }));
    if !unsafe {
        SetWindowSubclass(
            hwnd,
            Some(taskbar_subclass_proc),
            TASKBAR_SUBCLASS_ID,
            context as usize,
        )
    }
    .as_bool()
    {
        unsafe { drop(Box::from_raw(context)) };
        return Err(tauri::Error::InvalidWindowHandle);
    }
    Ok(())
}

pub fn install_windows_media_controls(app: &AppHandle) -> tauri::Result<()> {
    let manager = app.state::<PlaybackManager>();
    manager
        .with_player(|player| player.install_system_media_controls(app))
        .map_err(|error| {
            tauri::Error::Setup((Box::new(error) as Box<dyn std::error::Error>).into())
        })
}

pub(super) struct TaskbarContext {
    app: AppHandle,
    taskbar_created_message: u32,
}

unsafe extern "system" fn taskbar_subclass_proc(
    hwnd: windows::Win32::Foundation::HWND,
    message: u32,
    wparam: windows::Win32::Foundation::WPARAM,
    lparam: windows::Win32::Foundation::LPARAM,
    _: usize,
    context: usize,
) -> windows::Win32::Foundation::LRESULT {
    use windows::Win32::UI::{
        Shell::{DefSubclassProc, RemoveWindowSubclass, THBN_CLICKED},
        WindowsAndMessaging::{WM_COMMAND, WM_DPICHANGED, WM_NCDESTROY},
    };

    let taskbar = unsafe { &*(context as *const TaskbarContext) };
    if message == taskbar.taskbar_created_message {
        add_taskbar_buttons(hwnd, TASKBAR_PLAYING.load(Ordering::Acquire));
    } else if message == WM_DPICHANGED {
        let dpi = (wparam.0 & 0xffff) as u32;
        update_taskbar_button_for_dpi(hwnd, TASKBAR_PLAYING.load(Ordering::Acquire), dpi);
    } else if message == WM_COMMAND && ((wparam.0 >> 16) & 0xffff) as u32 == THBN_CLICKED {
        match (wparam.0 & 0xffff) as u32 {
            TASKBAR_PREVIOUS_ID => {
                session::tell("playback://previous", ());
            }
            TASKBAR_PLAY_ID => {
                obey(&taskbar.app, SystemControl::Play);
            }
            TASKBAR_PAUSE_ID => {
                obey(&taskbar.app, SystemControl::Pause);
            }
            TASKBAR_NEXT_ID => {
                session::tell("playback://next", ());
            }
            _ => {}
        }
    } else if message == WM_NCDESTROY {
        TASKBAR_HWND.store(0, Ordering::Release);
        unsafe {
            let _ = RemoveWindowSubclass(hwnd, Some(taskbar_subclass_proc), TASKBAR_SUBCLASS_ID);
            drop(Box::from_raw(context as *mut TaskbarContext));
        }
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

pub(super) fn create_transport_icon(
    ico: &[u8],
    size: u32,
) -> windows::Win32::UI::WindowsAndMessaging::HICON {
    use windows::Win32::UI::WindowsAndMessaging::{CreateIconFromResourceEx, LR_DEFAULTCOLOR};

    let resource = ico_resource(ico, size).expect("taskbar ICO must contain the requested size");
    unsafe {
        CreateIconFromResourceEx(
            resource,
            true,
            0x0003_0000,
            size as i32,
            size as i32,
            LR_DEFAULTCOLOR,
        )
        .expect("taskbar transport icon must be created")
    }
}

pub(super) fn ico_resource(ico: &[u8], size: u32) -> Option<&[u8]> {
    if ico.len() < 6 || u16::from_le_bytes([ico[0], ico[1]]) != 0 {
        return None;
    }
    let count = u16::from_le_bytes([ico[4], ico[5]]) as usize;
    (0..count).find_map(|index| {
        let entry = 6 + index * 16;
        let fields = ico.get(entry..entry + 16)?;
        let width = if fields[0] == 0 {
            256
        } else {
            fields[0] as u32
        };
        let height = if fields[1] == 0 {
            256
        } else {
            fields[1] as u32
        };
        if width != size || height != size {
            return None;
        }
        let length = u32::from_le_bytes(fields[8..12].try_into().ok()?) as usize;
        let offset = u32::from_le_bytes(fields[12..16].try_into().ok()?) as usize;
        ico.get(offset..offset.checked_add(length)?)
    })
}

pub(super) fn taskbar_button(
    id: u32,
    icon: windows::Win32::UI::WindowsAndMessaging::HICON,
    label: &str,
    shown: bool,
) -> windows::Win32::UI::Shell::THUMBBUTTON {
    use windows::Win32::UI::Shell::{
        THB_FLAGS, THB_ICON, THB_TOOLTIP, THBF_ENABLED, THBF_HIDDEN, THUMBBUTTON,
    };
    use windows::Win32::UI::WindowsAndMessaging::HICON;

    let mut tooltip = [0_u16; 260];
    for (target, value) in tooltip.iter_mut().zip(label.encode_utf16()) {
        *target = value;
    }
    THUMBBUTTON {
        dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
        iId: id,
        hIcon: HICON(icon.0),
        szTip: tooltip,
        dwFlags: if shown { THBF_ENABLED } else { THBF_HIDDEN },
        ..Default::default()
    }
}

macro_rules! taskbar_ico {
    ($name:literal) => {
        include_bytes!(concat!(env!("OUT_DIR"), "/taskbar-", $name, ".ico")).as_slice()
    };
}

pub(super) struct TaskbarButtons {
    buttons: [windows::Win32::UI::Shell::THUMBBUTTON; 4],
    icons: [windows::Win32::UI::WindowsAndMessaging::HICON; 4],
}

impl Drop for TaskbarButtons {
    fn drop(&mut self) {
        use windows::Win32::UI::WindowsAndMessaging::DestroyIcon;

        for icon in self.icons {
            unsafe {
                let _ = DestroyIcon(icon);
            }
        }
    }
}

pub(super) fn taskbar_icon_size(dpi: u32) -> u32 {
    use windows::Win32::UI::{HiDpi::GetSystemMetricsForDpi, WindowsAndMessaging::SM_CXICON};

    const AVAILABLE: [u32; 16] = [
        32, 38, 40, 45, 48, 51, 56, 58, 64, 72, 80, 96, 112, 128, 144, 160,
    ];
    let desired = unsafe { GetSystemMetricsForDpi(SM_CXICON, dpi.max(96)) }.max(32) as u32;
    AVAILABLE
        .into_iter()
        .min_by_key(|size| size.abs_diff(desired))
        .unwrap_or(32)
}

pub(super) fn taskbar_buttons(playing: bool, dpi: u32) -> TaskbarButtons {
    let size = taskbar_icon_size(dpi);
    let icons = [
        create_transport_icon(taskbar_ico!("previous"), size),
        create_transport_icon(taskbar_ico!("play"), size),
        create_transport_icon(taskbar_ico!("pause"), size),
        create_transport_icon(taskbar_ico!("next"), size),
    ];
    let words = locale::words();
    let [previous, play, pause, next] = TASKBAR_BUTTON_IDS;
    let buttons = [
        taskbar_button(previous, icons[0], words.previous(), true),
        taskbar_button(play, icons[1], words.play(), !playing),
        taskbar_button(pause, icons[2], words.pause(), playing),
        taskbar_button(next, icons[3], words.next(), true),
    ];
    TaskbarButtons { buttons, icons }
}

pub(super) fn with_taskbar(operation: impl FnOnce(&windows::Win32::UI::Shell::ITaskbarList3)) {
    use windows::Win32::{
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoUninitialize,
        },
        UI::Shell::{ITaskbarList3, TaskbarList},
    };

    unsafe {
        let initialized = CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok();
        if let Ok(taskbar) = CoCreateInstance::<_, ITaskbarList3>(
            &TaskbarList,
            None::<&windows::core::IUnknown>,
            CLSCTX_INPROC_SERVER,
        ) {
            let _ = taskbar.HrInit();
            operation(&taskbar);
        }
        if initialized {
            CoUninitialize();
        }
    }
}

pub(super) fn add_taskbar_buttons(hwnd: windows::Win32::Foundation::HWND, playing: bool) {
    use windows::Win32::UI::HiDpi::GetDpiForWindow;

    TASKBAR_PLAYING.store(playing, Ordering::Release);
    let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
    let resources = taskbar_buttons(playing, dpi);
    with_taskbar(|taskbar| unsafe {
        let _ = taskbar.ThumbBarAddButtons(hwnd, &resources.buttons);
    });
}

pub(super) fn update_taskbar_button(playing: bool) {
    use windows::Win32::Foundation::HWND;

    TASKBAR_PLAYING.store(playing, Ordering::Release);
    let value = TASKBAR_HWND.load(Ordering::Acquire);
    if value == 0 {
        return;
    }
    let hwnd = HWND(value as *mut _);
    let dpi = unsafe { windows::Win32::UI::HiDpi::GetDpiForWindow(hwnd) }.max(96);
    update_taskbar_button_for_dpi(hwnd, playing, dpi);
}

pub(super) fn update_taskbar_button_for_dpi(
    hwnd: windows::Win32::Foundation::HWND,
    playing: bool,
    dpi: u32,
) {
    TASKBAR_PLAYING.store(playing, Ordering::Release);
    let resources = taskbar_buttons(playing, dpi);
    with_taskbar(|taskbar| unsafe {
        let _ = taskbar.ThumbBarUpdateButtons(hwnd, &resources.buttons);
    });
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use super::*;

    #[test]
    fn taskbar_transport_buttons_keep_the_expected_order() {
        assert_eq!(
            TASKBAR_BUTTON_IDS,
            [
                TASKBAR_PREVIOUS_ID,
                TASKBAR_PLAY_ID,
                TASKBAR_PAUSE_ID,
                TASKBAR_NEXT_ID
            ]
        );
    }

    #[test]
    fn taskbar_transport_buttons_use_the_playback_locale() {
        locale::set("ja-JP");
        let resources = taskbar_buttons(false, 96);
        let tooltip = |button: &windows::Win32::UI::Shell::THUMBBUTTON| {
            let end = button
                .szTip
                .iter()
                .position(|value| *value == 0)
                .unwrap_or(button.szTip.len());
            String::from_utf16_lossy(&button.szTip[..end])
        };
        assert_eq!(tooltip(&resources.buttons[0]), "前へ");
        assert_eq!(tooltip(&resources.buttons[1]), "再生");
        assert_eq!(tooltip(&resources.buttons[2]), "一時停止");
        assert_eq!(tooltip(&resources.buttons[3]), "次へ");
        locale::set("en-US");
    }

    #[test]
    fn taskbar_offers_either_to_play_or_to_pause() {
        use windows::Win32::UI::Shell::THBF_HIDDEN;

        let shown = |playing| -> Vec<u32> {
            let resources = taskbar_buttons(playing, 96);
            let buttons = resources.buttons.iter();
            buttons
                .filter(|button| !button.dwFlags.contains(THBF_HIDDEN))
                .map(|button| button.iId)
                .collect()
        };
        assert_eq!(
            shown(false),
            [TASKBAR_PREVIOUS_ID, TASKBAR_PLAY_ID, TASKBAR_NEXT_ID]
        );
        assert_eq!(
            shown(true),
            [TASKBAR_PREVIOUS_ID, TASKBAR_PAUSE_ID, TASKBAR_NEXT_ID]
        );
    }

    #[test]
    fn taskbar_transport_icos_are_distinct_and_png_compressed() {
        let previous = taskbar_ico!("previous");
        let play = taskbar_ico!("play");
        let pause = taskbar_ico!("pause");
        let next = taskbar_ico!("next");

        assert_ne!(previous, next);
        assert_ne!(play, pause);
        for ico in [previous, play, pause, next] {
            assert_eq!(u16::from_le_bytes([ico[4], ico[5]]), 16);
            for size in [
                32, 38, 40, 45, 48, 51, 56, 58, 64, 72, 80, 96, 112, 128, 144, 160,
            ] {
                assert!(
                    ico_resource(ico, size)
                        .is_some_and(|resource| resource.starts_with(b"\x89PNG")),
                    "the ICO must contain a PNG-compressed {size}px entry"
                );
            }
        }
    }

    #[test]
    fn taskbar_transport_rasters_cover_windows_scale_factors() {
        for (dpi, size) in [
            (96, 32),
            (115, 38),
            (120, 40),
            (134, 45),
            (144, 48),
            (154, 51),
            (168, 56),
            (173, 58),
            (192, 64),
            (216, 72),
            (240, 80),
            (288, 96),
            (336, 112),
            (384, 128),
            (432, 144),
            (480, 160),
        ] {
            assert_eq!(taskbar_icon_size(dpi), size, "unexpected size at {dpi} DPI");
            drop(taskbar_buttons(false, dpi));
        }
    }
}

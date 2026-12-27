//! Reads the OS device name. Other devices display this name until the user renames it in
//! Streamist, and the OAuth consent page suggests it during sign-in.

/// Maximum device name length accepted by the server, measured in UTF-16 code units (matching JS).
const MAX_UNITS: usize = 80;

pub fn get() -> Option<String> {
    clean(&of_system()?)
}

#[cfg(target_os = "windows")]
fn of_system() -> Option<String> {
    use windows::Win32::System::SystemInformation::{
        ComputerNamePhysicalDnsHostname, GetComputerNameExW,
    };
    use windows_core::PWSTR;

    // Use the DNS hostname (up to 63 chars) rather than the NetBIOS name (uppercase, max 15 chars).
    let mut name = [0_u16; 256];
    let mut length = name.len() as u32;
    // SAFETY: the buffer holds as many units as `length` says, and both outlive the call.
    unsafe {
        GetComputerNameExW(
            ComputerNamePhysicalDnsHostname,
            Some(PWSTR(name.as_mut_ptr())),
            &mut length,
        )
    }
    .ok()?;
    Some(String::from_utf16_lossy(name.get(..length as usize)?))
}

#[cfg(target_os = "android")]
fn of_system() -> Option<String> {
    crate::android_context::device_name()
}

#[cfg(not(any(target_os = "windows", target_os = "android")))]
fn of_system() -> Option<String> {
    None
}

/// Sanitizes and truncates `name` to server limits, returning `None` if empty.
fn clean(name: &str) -> Option<String> {
    let name: String = name.chars().filter(|char| !char.is_control()).collect();
    let mut units = 0;
    let name: String = name
        .trim()
        .chars()
        .take_while(|char| {
            units += char.len_utf16();
            units <= MAX_UNITS
        })
        .collect();
    let name = name.trim_end();
    (!name.is_empty()).then(|| name.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_a_name_that_the_server_takes() {
        assert_eq!(
            clean(" 太郎の Pixel 9\n").as_deref(),
            Some("太郎の Pixel 9")
        );
        assert_eq!(clean(" \0 "), None);
        assert_eq!(clean(&"a".repeat(100)), Some("a".repeat(80)));
        // Each surrogate-pair emoji uses 2 UTF-16 code units and must not be split.
        assert_eq!(clean(&"🎵".repeat(50)), Some("🎵".repeat(40)));
        assert_eq!(clean(&format!("a{}", "🎵".repeat(50))), {
            Some(format!("a{}", "🎵".repeat(39)))
        });
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn finds_the_name_of_this_computer() {
        let told = std::process::Command::new("hostname").output().unwrap();
        let told = String::from_utf8(told.stdout).unwrap();
        assert_eq!(get().as_deref(), Some(told.trim()));
    }
}

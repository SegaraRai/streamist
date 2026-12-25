//! What this device is called in the settings of its system. Other devices list the app by it until
//! the user names it in Streamist, and the consent page suggests it for the sign-in.

/// The longest name the server takes, in UTF-16 units as JavaScript counts them.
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

    // Not the NetBIOS name, which is in capitals and ends after 15 characters. A name of a host has
    // at most 63.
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

/// The name as the server takes one, or nothing if that leaves none.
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
        // Each of these takes two units, and none is cut in half.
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

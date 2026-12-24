use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};

/// Android plays on unless told otherwise, as its players do; a closed window ends the app.
const STAYS: bool = cfg!(target_os = "android");

#[derive(Clone, Default, Deserialize, Serialize)]
struct Saved {
    stays: Option<bool>,
    /// Whether the user was told where the app went.
    #[serde(default)]
    told: bool,
}

/// Whether the app stays when the user closes it. The host keeps the choice, as it needs it when no
/// page is there.
#[derive(Clone)]
pub struct Closing(Arc<Inner>);

struct Inner {
    path: PathBuf,
    saved: Mutex<Saved>,
}

impl Closing {
    /// Reads the choice; without one, or an unreadable one, it is the platform's default.
    pub fn open(data: &Path) -> Self {
        let path = data.join("closing.json");
        let saved = std::fs::read(&path)
            .ok()
            .and_then(|json| serde_json::from_slice(&json).ok())
            .unwrap_or_default();
        Self(Arc::new(Inner {
            path,
            saved: Mutex::new(saved),
        }))
    }

    pub fn stays(&self) -> bool {
        let saved = self.0.saved.lock().expect("no holder panics");
        saved.stays.unwrap_or(STAYS)
    }

    pub fn set_stays(&self, stays: bool) -> std::io::Result<()> {
        self.change(|saved| saved.stays = Some(stays))
    }

    /// Whether the user has yet to be told where the app goes; from now on they have been.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub fn first_time(&self) -> bool {
        let told = self.0.saved.lock().expect("no holder panics").told;
        !told && self.change(|saved| saved.told = true).is_ok()
    }

    fn change(&self, change: impl FnOnce(&mut Saved)) -> std::io::Result<()> {
        let mut saved = self.0.saved.lock().expect("no holder panics");
        let mut changed = saved.clone();
        change(&mut changed);
        let temporary = self.0.path.with_extension("tmp");
        std::fs::write(&temporary, serde_json::to_vec(&changed)?)?;
        std::fs::rename(temporary, &self.0.path)?;
        *saved = changed;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_choice_and_tells_the_user_once() {
        let folder = std::env::temp_dir().join(format!("streamist-closing-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let closing = Closing::open(&folder);
        assert_eq!(closing.stays(), STAYS);
        assert!(closing.first_time());
        closing.set_stays(!STAYS).unwrap();

        let again = Closing::open(&folder);
        assert_eq!(again.stays(), !STAYS);
        assert!(!again.first_time());

        std::fs::write(folder.join("closing.json"), "{").unwrap();
        assert_eq!(Closing::open(&folder).stays(), STAYS);
        std::fs::remove_dir_all(&folder).unwrap();
    }
}

//! The part of a release's `latest.json` that the Android app reads. The rest is for Tauri's
//! updater, which has no Android support (tools/release/src/updater-manifest.ts).

use semver::Version;
use serde::Deserialize;
use url::Url;

#[derive(Deserialize)]
struct Manifest {
    version: Version,
    android: Option<Package>,
}

#[derive(Deserialize)]
struct Package {
    url: Url,
}

pub struct Update {
    pub version: String,
    pub url: Url,
}

/// The release that `manifest` describes, if it is newer than `current` and has an Android app.
pub fn newer(manifest: &[u8], current: &Version) -> Result<Option<Update>, String> {
    let Manifest { version, android } =
        serde_json::from_slice(manifest).map_err(|error| error.to_string())?;
    Ok(android
        .filter(|_| version > *current)
        .map(|package| Update {
            version: version.to_string(),
            url: package.url,
        }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MANIFEST: &str = r#"{
        "version": "0.10.0",
        "platforms": { "windows-x86_64": { "signature": "s", "url": "https://example.com/a.exe" } },
        "android": { "url": "https://example.com/a.apk" }
    }"#;

    fn found(manifest: &str, current: &str) -> Option<String> {
        newer(manifest.as_bytes(), &current.parse().unwrap())
            .unwrap()
            .map(|update| format!("{} {}", update.version, update.url))
    }

    #[test]
    fn offers_only_newer_versions() {
        let update = Some("0.10.0 https://example.com/a.apk".to_owned());
        assert_eq!(found(MANIFEST, "0.9.0"), update);
        assert_eq!(found(MANIFEST, "0.10.0-beta.1"), update);
        assert_eq!(found(MANIFEST, "0.10.0"), None);
        assert_eq!(found(MANIFEST, "1.0.0"), None);
    }

    #[test]
    fn a_release_may_lack_the_android_app() {
        assert_eq!(
            found(r#"{ "version": "2.0.0", "platforms": {} }"#, "1.0.0"),
            None
        );
    }

    /// Tauri's updater reads the same file and must not trip over the Android part.
    #[cfg(target_os = "windows")]
    #[test]
    fn the_windows_updater_reads_the_same_manifest() {
        let release: tauri_plugin_updater::RemoteRelease = serde_json::from_str(MANIFEST).unwrap();
        assert_eq!(release.version.to_string(), "0.10.0");
        assert!(release.download_url("windows-x86_64").is_ok());
    }
}

use serde::Deserialize;
use url::Url;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NativeProfileConfig {
    channel: NativeChannel,
    oauth_client_id: NativeClientIds,
    android_redirect_uri: String,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
enum NativeChannel {
    Production,
    Debug,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NativeClientIds {
    windows: String,
    android: String,
}

#[derive(Clone)]
pub struct NativeProfile {
    api_origin: Url,
    windows_client_id: String,
    android_client_id: String,
    #[cfg(target_os = "android")]
    android_redirect_uri: Url,
    credential_service: String,
}

impl NativeProfile {
    pub fn from_tauri(config: &tauri::Config) -> Result<Self, String> {
        let value = config
            .plugins
            .0
            .get("streamist")
            .ok_or("Tauri config is missing plugins.streamist")?
            .clone();
        let profile: NativeProfileConfig =
            serde_json::from_value(value).map_err(|error| error.to_string())?;
        let expected = match profile.channel {
            NativeChannel::Production => "app.streamist.player",
            NativeChannel::Debug => "app.streamist.player.debug",
        };
        if config.identifier != expected
            || profile.android_redirect_uri != format!("{expected}:/oauth/callback")
        {
            return Err("Native channel and redirect must match the app identifier".into());
        }
        #[cfg(target_os = "android")]
        let android_redirect_uri =
            Url::parse(&profile.android_redirect_uri).map_err(|e| e.to_string())?;
        let api_origin = Url::parse("https://unconfigured.invalid/").unwrap();
        if profile.oauth_client_id.windows.is_empty() || profile.oauth_client_id.android.is_empty()
        {
            return Err("native OAuth client IDs must not be empty".into());
        }
        Ok(Self {
            api_origin,
            windows_client_id: profile.oauth_client_id.windows,
            android_client_id: profile.oauth_client_id.android,
            #[cfg(target_os = "android")]
            android_redirect_uri,
            credential_service: config.identifier.clone(),
        })
    }

    /// A bare host such as `streamist.example.com` means its HTTPS origin.
    pub fn for_server(&self, value: &str) -> Result<Self, String> {
        let value = value.trim();
        let url = if value.contains("://") {
            Url::parse(value)
        } else {
            Url::parse(&format!("https://{value}"))
        }
        .map_err(|e| e.to_string())?;
        if url.scheme() != "https"
            || url.host_str().is_none()
            || url.as_str() != format!("{}/", url.origin().ascii_serialization())
        {
            return Err("Enter an HTTPS server URL or domain without a path or credentials".into());
        }
        Ok(Self {
            api_origin: url,
            ..self.clone()
        })
    }

    pub fn endpoint(&self, path: &str) -> Url {
        self.api_origin
            .join(path)
            .expect("validated API origin must accept relative paths")
    }

    pub fn origin(&self) -> url::Origin {
        self.api_origin.origin()
    }

    pub fn client_id(&self) -> &str {
        if cfg!(target_os = "android") {
            &self.android_client_id
        } else {
            &self.windows_client_id
        }
    }

    pub fn credential_service(&self) -> &str {
        &self.credential_service
    }

    #[cfg(target_os = "android")]
    pub fn android_redirect_uri(&self) -> &Url {
        &self.android_redirect_uri
    }

    #[cfg(test)]
    pub fn test() -> Self {
        Self {
            api_origin: Url::parse("https://streamist.example").unwrap(),
            windows_client_id: "streamist-windows".into(),
            android_client_id: "streamist-android-debug".into(),
            #[cfg(target_os = "android")]
            android_redirect_uri: Url::parse("app.streamist.player.debug:/oauth/callback").unwrap(),
            credential_service: "app.streamist.player.debug".into(),
        }
    }

    /// A profile for a server of a test, which may use plain HTTP.
    #[cfg(test)]
    pub fn test_at(origin: &str) -> Self {
        Self {
            api_origin: Url::parse(origin).unwrap(),
            ..Self::test()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROFILE_CONFIGS: [(&str, &str, &str); 2] = [
        (
            include_str!("../tauri.production.conf.json"),
            "app.streamist.player",
            "https://streamist.example/",
        ),
        (
            include_str!("../tauri.conf.json"),
            "app.streamist.player.debug",
            "https://streamist.example/",
        ),
    ];

    #[test]
    fn checked_in_profiles_are_valid_and_isolated() {
        let mut identifiers = std::collections::HashSet::new();
        let mut credential_services = std::collections::HashSet::new();
        for (source, expected_identifier, expected_origin) in PROFILE_CONFIGS {
            let config: tauri::Config = serde_json::from_str(source).unwrap();
            let profile = NativeProfile::from_tauri(&config).unwrap();
            assert_eq!(config.identifier, expected_identifier);
            let profile = profile.for_server(expected_origin).unwrap();
            assert_eq!(profile.api_origin.as_str(), expected_origin);
            for bad in [
                "http://example.org",
                "https://user@streamist.example",
                "https://example.org/api",
                "https://example.org/?x",
            ] {
                assert!(profile.for_server(bad).is_err());
            }
            assert_eq!(profile.credential_service(), expected_identifier);
            assert!(identifiers.insert(config.identifier));
            assert!(credential_services.insert(profile.credential_service));
        }
    }

    #[test]
    fn a_bare_domain_means_its_https_origin() {
        let config: tauri::Config = serde_json::from_str(PROFILE_CONFIGS[0].0).unwrap();
        let profile = NativeProfile::from_tauri(&config).unwrap();
        for (input, origin) in [
            ("streamist.example", "https://streamist.example/"),
            (" Streamist.Example/ ", "https://streamist.example/"),
            ("streamist.example:8443", "https://streamist.example:8443/"),
        ] {
            assert_eq!(
                profile.for_server(input).unwrap().api_origin.as_str(),
                origin
            );
        }
        for bad in ["streamist.example/api", "user@streamist.example", ""] {
            assert!(profile.for_server(bad).is_err(), "{bad}");
        }
    }
}

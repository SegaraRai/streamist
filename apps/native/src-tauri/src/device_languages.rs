//! The languages that the user prefers in the settings of the system, for the server to answer in.

use reqwest::header::{ACCEPT_LANGUAGE, HeaderMap, HeaderValue};

/// Has a request ask for the languages of the device, unless it asks for some. Neither WebView2 nor
/// Android's WebView says them in a request that the app answers.
pub fn ask_for(headers: &mut HeaderMap) {
    if !headers.contains_key(ACCEPT_LANGUAGE)
        && let Some(languages) = header(&get())
    {
        headers.insert(ACCEPT_LANGUAGE, languages);
    }
}

fn header(languages: &[String]) -> Option<HeaderValue> {
    if languages.is_empty() {
        return None;
    }
    HeaderValue::from_str(&languages.join(",")).ok()
}

/// The tags of the languages, such as `ja-JP`, most preferred first.
#[cfg(target_os = "windows")]
pub fn get() -> Vec<String> {
    windows::System::UserProfile::GlobalizationPreferences::Languages()
        .map(|tags| tags.into_iter().map(|tag| tag.to_string()).collect())
        .unwrap_or_default()
}

#[cfg(target_os = "android")]
fn get() -> Vec<String> {
    crate::android_context::languages()
        .map(|tags| tags.split(',').map(str::to_owned).collect())
        .unwrap_or_default()
}

#[cfg(not(any(target_os = "windows", target_os = "android")))]
fn get() -> Vec<String> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_the_languages_in_their_order() {
        assert_eq!(
            header(&["ja-JP".into(), "en-US".into()]),
            Some(HeaderValue::from_static("ja-JP,en-US"))
        );
        assert_eq!(header(&[]), None);
    }

    #[test]
    fn leaves_a_request_that_asks_for_a_language() {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("fr"));
        ask_for(&mut headers);
        assert_eq!(headers[ACCEPT_LANGUAGE], "fr");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn asks_for_the_languages_of_this_computer() {
        let mut headers = HeaderMap::new();
        ask_for(&mut headers);
        assert_eq!(headers.get(ACCEPT_LANGUAGE), header(&get()).as_ref());
        assert!(headers.contains_key(ACCEPT_LANGUAGE));
    }
}

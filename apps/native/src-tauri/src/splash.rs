//! The page that a window opens with. Rendering the first page of the app can take as long as the
//! server takes to answer, and until then the window would be empty.

use axum::{
    http::{HeaderValue, header},
    response::{Html, IntoResponse, Response},
};
use tauri::window::Color;

use crate::web::escape_attribute;

/// The canvas of the dark theme, as in `splash.html`.
pub const DARK: Color = Color(0x10, 0x10, 0x10, 0xff);
/// The canvas of the light theme, as in `splash.html`.
#[cfg(target_os = "windows")]
pub const LIGHT: Color = Color(0xf7, 0xf8, 0xfa, 0xff);

/// Serves the splash screen, which goes on to the page at `next` by itself.
pub fn page(next: &str) -> Response {
    let nonce = oauth2::CsrfToken::new_random();
    let nonce = nonce.secret();
    let root = if cfg!(target_os = "windows") {
        r#"<html lang="en" data-title-bar>"#
    } else {
        r#"<html lang="en">"#
    };
    let html = include_str!("splash.html")
        .replace(r#"<html lang="en">"#, root)
        .replace(r#"nonce="""#, &format!(r#"nonce="{nonce}""#))
        .replace(
            r#"data-next="""#,
            &format!(r#"data-next="{}""#, escape_attribute(next)),
        );
    let policy = format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; \
         base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    let mut response = Html(html).into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_str(&policy).expect("a nonce is base64url"),
    );
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn served(next: &str) -> (String, String) {
        let response = page(next);
        let policy = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .to_owned();
        let body = axum::body::to_bytes(response.into_body(), 64 * 1024)
            .await
            .unwrap();
        (policy, String::from_utf8(body.to_vec()).unwrap())
    }

    #[test]
    fn goes_on_to_the_next_page() {
        tauri::async_runtime::block_on(async {
            let (_, html) = served("/a/x/p/owner").await;
            assert!(html.contains(r#"<body data-next="/a/x/p/owner">"#));
            let (_, html) = served(r#"/"><script>&"#).await;
            assert!(html.contains(r#"<body data-next="/&quot;&gt;&lt;script&gt;&amp;">"#));
        });
    }

    #[test]
    fn allows_only_its_own_code() {
        tauri::async_runtime::block_on(async {
            let (policy, html) = served("/login").await;
            let nonce = policy
                .split_once("script-src 'nonce-")
                .and_then(|(_, rest)| rest.split_once('\''))
                .map(|(nonce, _)| nonce)
                .unwrap();
            assert!(!nonce.is_empty());
            assert_eq!(html.matches("<script").count(), 2);
            assert_eq!(html.matches("<style").count(), 1);
            assert_eq!(html.matches(&format!(r#"nonce="{nonce}""#)).count(), 3);
            assert_ne!(policy, served("/login").await.0);
        });
    }
}

use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder, http};

use crate::auth::accounts::Accounts;

const IMAGE_PREFIX: &str = "/media/image/";

/// Splits `/a/{account}/p/{profile}/media/image/{id}` into its scope and the media path.
fn split_scope(path: &str) -> Option<(&str, &str, &str)> {
    let rest = path.strip_prefix("/a/")?;
    let (account, rest) = rest.split_once('/')?;
    let rest = rest.strip_prefix("p/")?;
    let (profile, rest) = rest.split_once('/')?;
    Some((account, profile, path.get(path.len() - rest.len() - 1..)?))
}

fn is_safe_image_path(path: &str) -> bool {
    let Some(id) = path.strip_prefix(IMAGE_PREFIX) else {
        return false;
    };
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn error_response(status: http::StatusCode) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(
            status
                .canonical_reason()
                .unwrap_or("Media request failed")
                .as_bytes()
                .to_vec(),
        )
        .expect("static media error response must be valid")
}

pub(crate) fn handle<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let method = request.method().clone();
    // The producer must emit `/media/image/<id>` literally. Do not percent-decode here:
    // accepting encoded separators masks URL-construction regressions and broadens the
    // privileged protocol's input surface. Encoded or double-encoded paths are rejected.
    let full_path = request.uri().path().to_owned();
    let Some((account, profile, path)) = split_scope(&full_path) else {
        responder.respond(error_response(http::StatusCode::BAD_REQUEST));
        return;
    };
    if method != http::Method::GET || !is_safe_image_path(path) {
        responder.respond(error_response(http::StatusCode::BAD_REQUEST));
        return;
    }
    let Ok(scope) = context
        .app_handle()
        .state::<Accounts>()
        .scope(account, profile)
    else {
        responder.respond(error_response(http::StatusCode::UNAUTHORIZED));
        return;
    };
    let path = path.to_owned();
    tauri::async_runtime::spawn(async move {
        let source = scope.auth.media_source_for_path(&path);
        let response = match scope.media_response(source.as_str(), None).await {
            Ok(response) => response,
            Err(_) => {
                responder.respond(error_response(http::StatusCode::UNAUTHORIZED));
                return;
            }
        };
        let status = response.status().as_u16();
        let content_type = response
            .headers()
            .get("content-type")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("application/octet-stream")
            .to_owned();

        let body = match response.bytes().await {
            Ok(body) => body.to_vec(),
            Err(_) => {
                responder.respond(error_response(http::StatusCode::BAD_GATEWAY));
                return;
            }
        };
        let builder = http::Response::builder()
            .status(status)
            .header(http::header::CONTENT_TYPE, content_type)
            .header(http::header::CONTENT_LENGTH, body.len().to_string())
            .header(http::header::CACHE_CONTROL, "private, no-store");
        responder.respond(
            builder
                .body(body)
                .unwrap_or_else(|_| error_response(http::StatusCode::BAD_GATEWAY)),
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_exact_image_media_paths() {
        assert!(is_safe_image_path("/media/image/cover_01-test"));
        assert!(!is_safe_image_path("/media/audio/track"));
        assert!(!is_safe_image_path("/media/image/../secret"));
        assert!(!is_safe_image_path("/media/image/cover/variant"));
        assert!(!is_safe_image_path("/media/image/"));
    }

    #[test]
    fn splits_the_scope_from_the_media_path() {
        assert_eq!(
            split_scope("/a/abc/p/owner/media/image/cover"),
            Some(("abc", "owner", "/media/image/cover"))
        );
        assert_eq!(split_scope("/media/image/cover"), None);
        assert_eq!(split_scope("/a/abc/media/image/cover"), None);
    }

    #[test]
    fn rejects_encoded_paths_instead_of_repairing_them() {
        assert!(!is_safe_image_path("/%2Fmedia%2Fimage%2Fcover_01-test"));
        assert!(!is_safe_image_path(
            "/%252Fmedia%252Fimage%252Fcover_01-test"
        ));
        assert!(!is_safe_image_path("/media%2Fimage%2Fcover_01-test"));
    }
}

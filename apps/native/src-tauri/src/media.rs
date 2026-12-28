use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder, http};

use crate::{auth::accounts::Accounts, offline::Offline, web};

/// Encoded images, and original files, which the image viewer shows.
const IMAGE_PREFIXES: [&str; 2] = ["/media/image/", "/media/source/"];

/// Splits `/a/{account}/p/{profile}/media/image/{id}` into its scope and the media path.
fn split_scope(path: &str) -> Option<(&str, &str, &str)> {
    let rest = path.strip_prefix("/a/")?;
    let (account, rest) = rest.split_once('/')?;
    let rest = rest.strip_prefix("p/")?;
    let (profile, rest) = rest.split_once('/')?;
    Some((account, profile, path.get(path.len() - rest.len() - 1..)?))
}

fn is_safe_image_path(path: &str) -> bool {
    let Some(id) = IMAGE_PREFIXES
        .iter()
        .find_map(|prefix| path.strip_prefix(prefix))
    else {
        return false;
    };
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

/// Validates the server's `Content-Type` header, allowing only non-SVG `image/*` types and
/// falling back to `application/octet-stream` so this privileged scheme never renders documents.
fn image_content_type(server: Option<&str>) -> &str {
    match server {
        Some(value)
            if value.starts_with("image/")
                && !value.starts_with("image/svg")
                && value
                    .bytes()
                    .all(|byte| byte.is_ascii_graphic() || byte == b' ') =>
        {
            value
        }
        _ => "application/octet-stream",
    }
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

/// Builds an image response with CORS allowed for the app origin so the web player can read pixels
/// (e.g., to convert AVIF artwork to JPEG for Windows media controls, which do not support AVIF).
fn image_response(status: u16, content_type: &str, body: Vec<u8>) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .status(status)
        .header(http::header::CONTENT_TYPE, content_type)
        .header(http::header::CONTENT_LENGTH, body.len().to_string())
        .header(
            http::header::CACHE_CONTROL,
            // Files never change under their ID, and the URL names the account and profile.
            if status == 200 {
                "private, max-age=31536000, immutable"
            } else {
                "private, no-store"
            },
        )
        .header(http::header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(
            http::header::ACCESS_CONTROL_ALLOW_ORIGIN,
            web::SCHEME.origin(),
        )
        .header(
            http::header::CONTENT_SECURITY_POLICY,
            "sandbox; default-src 'none'",
        )
        .body(body)
        .unwrap_or_else(|_| error_response(http::StatusCode::BAD_GATEWAY))
}

pub fn handle<R: Runtime>(
    context: UriSchemeContext<'_, R>,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let method = request.method().clone();
    // The producer must emit `/media/image/<id>` or `/media/source/<id>` literally. Do not percent-decode here:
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
    // Image paths are content-addressed/immutable, so cached offline files can be served directly.
    let saved = context.app_handle().state::<Offline>().file(account, &path);
    tauri::async_runtime::spawn(async move {
        if let Some((file, content_type)) = saved
            && let Ok(body) = tokio::fs::read(file).await
        {
            let content_type = image_content_type(Some(&content_type));
            responder.respond(image_response(200, content_type, body));
            return;
        }
        let source = scope.auth.media_source_for_path(&path);
        let response = match scope.media_response(source.as_str(), None).await {
            Ok(response) => response,
            Err(_) => {
                responder.respond(error_response(http::StatusCode::UNAUTHORIZED));
                return;
            }
        };
        let status = response.status().as_u16();
        let content_type = image_content_type(
            response
                .headers()
                .get("content-type")
                .and_then(|value| value.to_str().ok()),
        )
        .to_owned();

        let body = match response.bytes().await {
            Ok(body) => body.to_vec(),
            Err(_) => {
                responder.respond(error_response(http::StatusCode::BAD_GATEWAY));
                return;
            }
        };
        responder.respond(image_response(status, &content_type, body));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_only_raster_image_types() {
        assert_eq!(image_content_type(Some("image/avif")), "image/avif");
        assert_eq!(
            image_content_type(Some("image/svg+xml")),
            "application/octet-stream"
        );
        assert_eq!(
            image_content_type(Some("text/html")),
            "application/octet-stream"
        );
        assert_eq!(image_content_type(None), "application/octet-stream");
    }

    #[test]
    fn lets_only_the_app_pages_read_images() {
        let response = image_response(200, "image/avif", vec![1]);
        assert_eq!(
            response.headers()[http::header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "http://streamist.localhost"
        );
    }

    #[test]
    fn lets_the_page_keep_only_complete_images() {
        let cache_control = |status| {
            image_response(status, "image/avif", vec![1]).headers()[http::header::CACHE_CONTROL]
                .clone()
        };
        assert_eq!(cache_control(200), "private, max-age=31536000, immutable");
        assert_eq!(cache_control(404), "private, no-store");
    }

    #[test]
    fn accepts_only_exact_image_media_paths() {
        assert!(is_safe_image_path("/media/image/cover_01-test"));
        assert!(is_safe_image_path("/media/source/scan_01-test"));
        assert!(!is_safe_image_path("/media/audio/track"));
        assert!(!is_safe_image_path("/media/source/../secret"));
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

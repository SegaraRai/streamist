use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder, http};

use crate::{
    auth::accounts::Accounts,
    media_store::{MediaError, MediaRef, MediaStore},
    offline::Offline,
    web,
};

/// Splits `/a/{account}/p/{profile}/media/image/{id}` into its scope and the media path.
fn split_scope(path: &str) -> Option<(&str, &str, &str)> {
    let rest = path.strip_prefix("/a/")?;
    let (account, rest) = rest.split_once('/')?;
    let rest = rest.strip_prefix("p/")?;
    let (profile, rest) = rest.split_once('/')?;
    Some((account, profile, path.get(path.len() - rest.len() - 1..)?))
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
fn image_response(content_type: &str, body: Vec<u8>) -> http::Response<Vec<u8>> {
    http::Response::builder()
        .header(http::header::CONTENT_TYPE, content_type)
        .header(http::header::CONTENT_LENGTH, body.len().to_string())
        .header(
            http::header::CACHE_CONTROL,
            // Media files are immutable per ID, and the URL scopes them by account and profile. WebView2
            // caches them in memory; wry replaces this header with `no-store` on Android.
            if content_type.starts_with("image/") {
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
    let media = MediaRef::image(account, profile, path);
    let Some(media) = media.filter(|_| method == http::Method::GET) else {
        responder.respond(error_response(http::StatusCode::BAD_REQUEST));
        return;
    };
    let app = context.app_handle();
    // Check the account before it names a folder on disk.
    if app.state::<Accounts>().scope(account, profile).is_err() {
        responder.respond(error_response(http::StatusCode::UNAUTHORIZED));
        return;
    }
    // Image paths are immutable, so files saved offline can be served directly.
    let saved = app.state::<Offline>().file(account, path);
    let store = app.state::<MediaStore>().inner().clone();
    // On Android, wry times out responses after 30 seconds. The image download still completes and is cached,
    // so subsequent requests succeed.
    tauri::async_runtime::spawn(async move {
        if let Some((file, content_type)) = saved
            && let Ok(body) = tokio::fs::read(file).await
        {
            let content_type = image_content_type(Some(&content_type));
            responder.respond(image_response(content_type, body));
            return;
        }
        responder.respond(match store.image(&media).await {
            Ok(image) => image_response(image_content_type(Some(&image.content_type)), image.bytes),
            Err(MediaError::Missing) => error_response(http::StatusCode::NOT_FOUND),
            Err(MediaError::SignedOut) => error_response(http::StatusCode::UNAUTHORIZED),
            Err(MediaError::Closed | MediaError::Unreachable) => {
                error_response(http::StatusCode::BAD_GATEWAY)
            }
        });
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
        let response = image_response("image/avif", vec![1]);
        assert_eq!(
            response.headers()[http::header::ACCESS_CONTROL_ALLOW_ORIGIN],
            "http://streamist.localhost"
        );
    }

    #[test]
    fn sets_immutable_cache_control_only_for_images() {
        let cache_control = |content_type| {
            image_response(content_type, vec![1]).headers()[http::header::CACHE_CONTROL].clone()
        };
        assert_eq!(
            cache_control("image/avif"),
            "private, max-age=31536000, immutable"
        );
        assert_eq!(
            cache_control("application/octet-stream"),
            "private, no-store"
        );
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
}

#[cfg(target_os = "windows")]
use tauri::{AppHandle, Manager};

#[cfg(target_os = "windows")]
use crate::auth::accounts::Scope;

#[cfg(target_os = "windows")]
use super::{PlaybackManager, PlaybackMedia};

/// Gives a loaded or reserved track its artwork for the system media controls once it has
/// arrived. Its address needs the account's credentials, which the controls cannot send,
/// so the app fetches the image itself; playback does not wait for it, and a missing image
/// only leaves the artwork out. When the frontend already converted the artwork to a PNG/JPEG
/// `data:` URL, it is decoded directly without a network fetch or requiring a Windows AVIF
/// codec extension.
#[cfg(target_os = "windows")]
pub(super) fn show_artwork_later(app: &AppHandle, auth: Scope, media: &PlaybackMedia) {
    let app = app.clone();
    let item = media.item.clone();
    let artwork = media.artwork.clone();
    if let Some(bytes) = artwork.as_deref().and_then(decode_artwork_data_url) {
        let manager = app.state::<PlaybackManager>();
        let _ = manager.with_player(|player| player.show_artwork(&item, Some(&bytes)));
        return;
    }
    tauri::async_runtime::spawn(async move {
        let image = match artwork {
            Some(artwork) if auth.auth.valid_media(&artwork) => {
                match auth.media_response(&artwork, None).await {
                    Ok(response) if response.status().is_success() => {
                        response.bytes().await.ok().map(|bytes| bytes.to_vec())
                    }
                    _ => None,
                }
            }
            _ => None,
        };
        let manager = app.state::<PlaybackManager>();
        let _ = manager.with_player(|player| player.show_artwork(&item, image.as_deref()));
    });
}

/// Decodes a `data:image/jpeg;base64,…` or `data:image/png;base64,…` URL up to 2 MiB.
#[cfg(any(target_os = "windows", test))]
fn decode_artwork_data_url(url: &str) -> Option<Vec<u8>> {
    const MAX_BYTES: usize = 2 * 1024 * 1024;
    let payload = url
        .strip_prefix("data:image/jpeg;base64,")
        .or_else(|| url.strip_prefix("data:image/png;base64,"))?;
    let estimated = payload.len() / 4 * 3;
    if payload.is_empty() || estimated > MAX_BYTES {
        return None;
    }
    let mut out = Vec::with_capacity(estimated);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for byte in payload.bytes() {
        let val = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => break,
            b'\r' | b'\n' | b' ' => continue,
            _ => return None,
        };
        buf = (buf << 6) | u32::from(val);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            if out.len() > MAX_BYTES {
                return None;
            }
        }
    }
    (!out.is_empty()).then_some(out)
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_jpeg_and_png_artwork_data_urls_and_rejects_others() {
        assert_eq!(
            super::decode_artwork_data_url("data:image/jpeg;base64,SGVsbG8=").as_deref(),
            Some(b"Hello".as_slice())
        );
        assert_eq!(
            super::decode_artwork_data_url("data:image/png;base64,iVBORw==").as_deref(),
            Some(&[0x89, 0x50, 0x4e, 0x47][..])
        );
        assert!(super::decode_artwork_data_url("https://music.example/media/image/1").is_none());
        assert!(super::decode_artwork_data_url("data:image/avif;base64,SGVsbG8=").is_none());
        assert!(super::decode_artwork_data_url("data:image/png;base64,!!!").is_none());
    }
}

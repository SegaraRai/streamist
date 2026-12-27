use std::path::Path;

use futures_util::StreamExt;
use reqwest::{Client, redirect::Policy};
use sha2::{Digest, Sha256};
use tokio::{
    fs::{self, File},
    io::AsyncWriteExt,
};
use tokio_util::io::ReaderStream;
use url::{Host, Url};

use crate::error::AppError;

/// Cache-Control header for stored objects, matching `MEDIA_CACHE_CONTROL` in `@streamist/core`.
const CACHE_CONTROL: &str = "private, max-age=14400, immutable";

#[derive(Debug)]
pub struct TransferResult {
    pub bytes: u64,
    pub sha256: String,
    /// CRC-32 checksum used by ZIP archives.
    pub crc32: u32,
}

/// The digests of a file, read once.
struct Digests {
    sha256: Sha256,
    crc32: crc32fast::Hasher,
}

impl Digests {
    fn new() -> Self {
        Self {
            sha256: Sha256::new(),
            crc32: crc32fast::Hasher::new(),
        }
    }

    fn update(&mut self, bytes: &[u8]) {
        self.sha256.update(bytes);
        self.crc32.update(bytes);
    }

    fn finish(self) -> (String, u32) {
        (
            hex_digest(self.sha256.finalize().as_slice()),
            self.crc32.finalize(),
        )
    }
}

pub fn client() -> Result<Client, AppError> {
    Client::builder()
        .redirect(Policy::none())
        .user_agent("streamist-transcoder/0.1")
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))
}

pub fn validate_signed_url(url: &Url, allow_http_localhost: bool) -> Result<(), AppError> {
    let localhost = match url.host() {
        Some(Host::Domain(host)) => {
            host.eq_ignore_ascii_case("localhost")
                || host.eq_ignore_ascii_case("host.docker.internal")
        }
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    };
    if url.scheme() != "https" && !(allow_http_localhost && url.scheme() == "http" && localhost) {
        return Err(AppError::Invalid(
            "signed URLs must use HTTPS (HTTP is only allowed for local integration tests)".into(),
        ));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AppError::Invalid("URL userinfo is not allowed".into()));
    }
    Ok(())
}

pub async fn download(
    client: &Client,
    url: &Url,
    path: &Path,
    max_bytes: u64,
) -> Result<TransferResult, AppError> {
    let response = client
        .get(url.clone())
        .send()
        .await
        .map_err(|error| sanitized_request_error("download", &error))?;
    if !response.status().is_success() {
        return Err(AppError::Upstream(format!(
            "download returned {}",
            response.status()
        )));
    }
    if response
        .content_length()
        .is_some_and(|size| size > max_bytes)
    {
        return Err(AppError::SizeLimit);
    }
    let mut file = File::create(path)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let mut total = 0u64;
    let mut digest = Digests::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|error| sanitized_request_error("download body", &error))?;
        total = total
            .checked_add(chunk.len() as u64)
            .ok_or(AppError::SizeLimit)?;
        if total > max_bytes {
            return Err(AppError::SizeLimit);
        }
        digest.update(&chunk);
        file.write_all(&chunk)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
    }
    file.flush()
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let (sha256, crc32) = digest.finish();
    Ok(TransferResult {
        bytes: total,
        sha256,
        crc32,
    })
}

pub async fn upload(
    client: &Client,
    url: &Url,
    path: &Path,
    content_type: &str,
    max_bytes: u64,
) -> Result<TransferResult, AppError> {
    let size = fs::metadata(path)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?
        .len();
    if size > max_bytes {
        return Err(AppError::SizeLimit);
    }
    let (sha256, crc32) = digest_file(path).await?;
    let body = reqwest::Body::wrap_stream(ReaderStream::new(
        File::open(path)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?,
    ));
    let response = client
        .put(url.clone())
        .header("cache-control", CACHE_CONTROL)
        .header("content-type", content_type)
        .header("content-length", size)
        .body(body)
        .send()
        .await
        .map_err(|error| sanitized_request_error("upload", &error))?;
    if !response.status().is_success() {
        return Err(AppError::Upstream(format!(
            "upload returned {}",
            response.status()
        )));
    }
    Ok(TransferResult {
        bytes: size,
        sha256,
        crc32,
    })
}

fn sanitized_request_error(operation: &str, error: &reqwest::Error) -> AppError {
    let category = if error.is_timeout() {
        "timeout"
    } else if error.is_connect() {
        "connection"
    } else if error.is_body() {
        "body"
    } else if error.is_decode() {
        "decode"
    } else {
        "request"
    };
    AppError::Upstream(format!("{operation} failed ({category})"))
}

/// Measure and hash a file that is already on disk, under the same limit as a download.
pub async fn local_input(path: &Path, max_bytes: u64) -> Result<TransferResult, AppError> {
    let bytes = fs::metadata(path)
        .await
        .map_err(|e| AppError::Invalid(format!("cannot read input: {e}")))?
        .len();
    if bytes > max_bytes {
        return Err(AppError::SizeLimit);
    }
    let (sha256, crc32) = digest_file(path).await?;
    Ok(TransferResult {
        bytes,
        sha256,
        crc32,
    })
}

async fn digest_file(path: &Path) -> Result<(String, u32), AppError> {
    let mut file = File::open(path)
        .await
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let mut digest = Digests::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = tokio::io::AsyncReadExt::read(&mut file, &mut buffer)
            .await
            .map_err(|e| AppError::Internal(e.to_string()))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(digest.finish())
}

pub(crate) fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(HEX[(byte >> 4) as usize] as char);
        output.push(HEX[(byte & 0x0f) as usize] as char);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn hashes_file_contents() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("fixture");
        fs::write(&path, b"streamist").await.unwrap();
        assert_eq!(
            digest_file(&path).await.unwrap(),
            (
                "01ad834a6826955a1a4cb01be96d229f0bd52f640f3e29e441de7c896c716802".to_owned(),
                crc32fast::hash(b"streamist")
            )
        );
    }

    #[tokio::test]
    async fn request_errors_do_not_expose_signed_url_credentials() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("download");
        let url = Url::parse("http://127.0.0.1:9/file?signature=secret").unwrap();
        let error = download(&client().unwrap(), &url, &path, 1024)
            .await
            .unwrap_err()
            .to_string();
        assert!(!error.contains("signature"));
        assert!(!error.contains("secret"));
        assert!(error.contains("connection"));
    }

    #[test]
    fn docker_desktop_host_is_allowed_only_for_explicit_local_tests() {
        let url = Url::parse("http://host.docker.internal:19090/input").unwrap();
        assert!(validate_signed_url(&url, true).is_ok());
        assert!(validate_signed_url(&url, false).is_err());
    }
}

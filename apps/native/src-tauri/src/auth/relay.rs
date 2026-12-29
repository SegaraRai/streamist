use std::{io::Read, time::Duration};

use flate2::read::GzDecoder;
use reqwest::{
    StatusCode,
    header::{CONTENT_ENCODING, HeaderMap},
};
use url::Url;

use super::{AuthError, manager::AuthManager, network_error};

/// Request headers a page may send to the API. Credentials, cookies, and hop-by-hop headers are
/// never forwarded: the host authenticates every request itself.
const FORWARDED_REQUEST_HEADERS: &[&str] = &[
    "accept",
    "accept-language",
    "content-type",
    "if-match",
    "if-none-match",
];

/// Response headers stripped because the body is returned fully decoded and unchunked.
const DROPPED_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "content-encoding",
    "content-length",
    "keep-alive",
    "set-cookie",
    "transfer-encoding",
];

/// Maximum number of retries for a rate-limited (HTTP 429) media request.
const MAX_RATE_LIMIT_RETRIES: u32 = 2;

/// Parses the `Retry-After` delay from a 429 response when it is 60 seconds or less; longer delays
/// indicate a daily quota limit that retrying cannot outlast.
fn rate_limit_wait(response: &reqwest::Response) -> Option<Duration> {
    if response.status() != StatusCode::TOO_MANY_REQUESTS {
        return None;
    }
    let seconds = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)?
        .to_str()
        .ok()?
        .trim()
        .parse::<u64>()
        .ok()?;
    (seconds <= 60).then(|| Duration::from_secs(seconds.max(1)))
}

/// Estimated gzip compression ratio for library entities, used to preallocate the decompression buffer.
const ZIPPED: usize = 15;

fn unzip(body: &[u8]) -> Result<Vec<u8>, AuthError> {
    let mut plain = Vec::with_capacity(body.len() * ZIPPED);
    GzDecoder::new(body)
        .read_to_end(&mut plain)
        .map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
    Ok(plain)
}

impl AuthManager {
    pub(crate) async fn media_response(
        &self,
        source: &str,
        range: Option<&str>,
        profile: Option<&str>,
    ) -> Result<reqwest::Response, AuthError> {
        let url =
            Url::parse(source).map_err(|error| AuthError::InvalidResponse(error.to_string()))?;
        if url.scheme() != "https"
            || url.origin() != self.profile.origin()
            || !url.path().starts_with("/media/")
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(AuthError::InvalidResponse(
                "native media URL is not a Streamist media URL".into(),
            ));
        }
        let mut attempt = 0;
        let mut renewed = false;
        loop {
            let token = self.access_token().await?;
            let mut request = self
                .client
                .get(url.clone())
                .bearer_auth(&token)
                .header("sec-streamist-native", "1")
                .header("accept-encoding", "identity")
                // A media response may legitimately stay open for the duration of a track.
                .timeout(Duration::from_secs(24 * 60 * 60));
            if let Some(profile_id) = profile {
                request = request.header("x-streamist-profile", profile_id);
            }
            if let Some(range) = range {
                request = request.header("range", range);
            }
            let response = request.send().await.map_err(network_error)?;
            if response.status() == StatusCode::UNAUTHORIZED && !renewed {
                // The server may have revoked the access token before its expiration time.
                renewed = true;
                self.discard_access_token(&token).await;
                continue;
            }
            match rate_limit_wait(&response) {
                Some(wait) if attempt < MAX_RATE_LIMIT_RETRIES => {
                    attempt += 1;
                    tokio::time::sleep(wait).await;
                }
                _ => return Ok(response),
            }
        }
    }

    /// Forwards a same-origin `/api/*` request from the page or from server rendering to the
    /// Streamist API with the access token, which never enters JavaScript.
    pub(crate) async fn api_response(
        &self,
        method: &reqwest::Method,
        path_and_query: &str,
        headers: &reqwest::header::HeaderMap,
        body: Vec<u8>,
        profile: Option<&str>,
    ) -> Result<(StatusCode, reqwest::header::HeaderMap, Vec<u8>), AuthError> {
        if !path_and_query.starts_with("/api/") || path_and_query.contains("..") {
            return Err(AuthError::InvalidResponse("Invalid API path".into()));
        }
        let large = path_and_query.starts_with("/api/library/");
        let token = self.access_token().await?;
        let url = self
            .profile
            .endpoint(path_and_query.trim_start_matches('/'));
        let mut outbound = self
            .client
            .request(method.clone(), url)
            .bearer_auth(token)
            .header("sec-streamist-native", "1")
            // HTML pages do not need compression, but library sync payloads compress significantly.
            .header("accept-encoding", if large { "gzip" } else { "identity" });
        let mut forwarded: HeaderMap = headers
            .iter()
            .filter(|(name, _)| FORWARDED_REQUEST_HEADERS.contains(&name.as_str()))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        // Include device languages on host-initiated requests so cached offline libraries match
        // the user's locale.
        crate::device_languages::ask_for(&mut forwarded);
        outbound = outbound.headers(forwarded);
        // The page's URL names the profile; a header from the page never overrides it.
        if let Some(profile_id) = profile {
            outbound = outbound.header("x-streamist-profile", profile_id);
        }
        if !body.is_empty() {
            outbound = outbound.body(body);
        }
        let response = outbound.send().await.map_err(network_error)?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            let _ = self.delete_refresh_token();
        }
        let mut headers = response.headers().clone();
        let zipped = headers
            .get(CONTENT_ENCODING)
            .is_some_and(|coding| coding == "gzip");
        for name in DROPPED_RESPONSE_HEADERS {
            headers.remove(*name);
        }
        let body = response.bytes().await.map_err(network_error)?.to_vec();
        let body = if zipped { unzip(&body)? } else { body };
        Ok((status, headers, body))
    }

    pub(crate) fn valid_media(&self, source: &str) -> bool {
        Url::parse(source).is_ok_and(|u| {
            u.origin() == self.profile.origin()
                && u.path().starts_with("/media/")
                && u.username().is_empty()
                && u.password().is_none()
                && u.query().is_none()
                && u.fragment().is_none()
        })
    }

    pub(crate) fn media_source_for_path(&self, path: &str) -> Url {
        self.profile.endpoint(path.trim_start_matches('/'))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(status: u16, retry_after: Option<&str>) -> reqwest::Response {
        let mut builder = tauri::http::Response::builder().status(status);
        if let Some(value) = retry_after {
            builder = builder.header("retry-after", value);
        }
        reqwest::Response::from(builder.body(Vec::<u8>::new()).unwrap())
    }

    #[test]
    fn waits_for_short_rate_limits_only() {
        assert_eq!(
            rate_limit_wait(&response(429, Some("30"))),
            Some(Duration::from_secs(30))
        );
        assert_eq!(
            rate_limit_wait(&response(429, Some("0"))),
            Some(Duration::from_secs(1))
        );
        assert_eq!(rate_limit_wait(&response(429, Some("3600"))), None);
        assert_eq!(rate_limit_wait(&response(429, None)), None);
        assert_eq!(rate_limit_wait(&response(200, Some("30"))), None);
    }
}

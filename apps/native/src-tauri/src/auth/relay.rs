use std::time::Duration;

use reqwest::StatusCode;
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

/// The response body is returned decoded and whole.
const DROPPED_RESPONSE_HEADERS: &[&str] = &[
    "connection",
    "content-encoding",
    "content-length",
    "keep-alive",
    "set-cookie",
    "transfer-encoding",
];

/// A rate-limited media request is tried again at most this many times.
const MAX_RATE_LIMIT_RETRIES: u32 = 2;

/// How long a 429 response asks to wait, when it is a minute or less; a longer wait is the
/// daily ceiling, which a retry cannot outlast.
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
        loop {
            let token = self.access_token().await?;
            let mut request = self
                .client
                .get(url.clone())
                .bearer_auth(token)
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
        let token = self.access_token().await?;
        let url = self
            .profile
            .endpoint(path_and_query.trim_start_matches('/'));
        let mut outbound = self
            .client
            .request(method.clone(), url)
            .bearer_auth(token)
            .header("sec-streamist-native", "1")
            // Responses reach the page whole, so they are never compressed in transit here.
            .header("accept-encoding", "identity");
        for (name, value) in headers {
            if !FORWARDED_REQUEST_HEADERS.contains(&name.as_str()) {
                continue;
            }
            outbound = outbound.header(name, value);
        }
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
        for name in DROPPED_RESPONSE_HEADERS {
            headers.remove(*name);
        }
        let body = response.bytes().await.map_err(network_error)?.to_vec();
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

    #[cfg(target_os = "windows")]
    pub(crate) async fn media_size(
        &self,
        source: &str,
        profile: Option<&str>,
    ) -> Result<u64, AuthError> {
        let response = self
            .media_response(source, Some("bytes=0-0"), profile)
            .await?;
        if !response.status().is_success() {
            return Err(AuthError::Network(format!(
                "media size request failed with status {}",
                response.status()
            )));
        }
        if let Some(total) = response
            .headers()
            .get("content-range")
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit('/').next())
            .and_then(|value| value.parse::<u64>().ok())
        {
            return Ok(total);
        }
        response
            .content_length()
            .ok_or_else(|| AuthError::Network("media response did not include a size".into()))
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

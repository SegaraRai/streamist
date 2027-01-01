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
    /// Streamist API with the access token, which never enters JavaScript. A 401 is answered by
    /// renewing the token once; only a refused renewal signs the account out.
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
        let url = self
            .profile
            .endpoint(path_and_query.trim_start_matches('/'));
        let mut outbound = self
            .client
            .request(method.clone(), url)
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
        let outbound = outbound.build().map_err(network_error)?;
        let mut renewed = false;
        let response = loop {
            let token = self.access_token().await?;
            let request = outbound
                .try_clone()
                .expect("a body in memory can be sent again");
            let response = reqwest::RequestBuilder::from_parts(self.client.clone(), request)
                .bearer_auth(&token)
                .send()
                .await
                .map_err(network_error)?;
            if response.status() != StatusCode::UNAUTHORIZED || renewed {
                break response;
            }
            // The server may have revoked the access token before its expiration time.
            renewed = true;
            self.discard_access_token(&token).await;
        };
        let status = response.status();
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
    use std::time::SystemTime;

    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;
    use crate::profile::NativeProfile;

    async fn hold(manager: &AuthManager, token: &str) {
        let mut state = manager.state.lock().await;
        state.access_token = Some(token.into());
        state.access_token_expires_at = Some(SystemTime::now() + Duration::from_secs(60));
    }

    /// Posts `body` with the access token `old`, which the server refuses, while a renewal replaces
    /// it with `new`. Returns the final status and the requests that the server received.
    async fn post_with_refused_token(accepts_new: bool) -> (StatusCode, Vec<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut manager = AuthManager::test();
        manager.profile =
            NativeProfile::test_at(&format!("http://{}", listener.local_addr().unwrap()));
        hold(&manager, "old").await;

        let renewing = manager.clone();
        let server = tauri::async_runtime::spawn(async move {
            let mut requests = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = String::new();
                while !request.ends_with("\r\n\r\nbody") {
                    let mut bytes = [0; 1024];
                    let read = stream.read(&mut bytes).await.unwrap();
                    assert_ne!(read, 0, "the request ended early: {request}");
                    request.push_str(std::str::from_utf8(&bytes[..read]).unwrap());
                }
                let accepted = accepts_new && request.contains("Bearer new\r\n");
                requests.push(request);
                hold(&renewing, "new").await;
                let status = if accepted {
                    "200 OK"
                } else {
                    "401 Unauthorized"
                };
                let answer =
                    format!("HTTP/1.1 {status}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
                stream.write_all(answer.as_bytes()).await.unwrap();
            }
            requests
        });

        let headers = HeaderMap::new();
        let answer = manager.api_response(
            &reqwest::Method::POST,
            "/api/playback/tickets",
            &headers,
            b"body".to_vec(),
            None,
        );
        let (status, _, _) = tokio::time::timeout(Duration::from_secs(10), answer)
            .await
            .expect("the request is sent at most twice")
            .unwrap();
        (status, server.await.unwrap())
    }

    #[test]
    fn sends_a_refused_request_again_with_a_renewed_token() {
        let (status, requests) = tauri::async_runtime::block_on(post_with_refused_token(true));
        assert_eq!(status, StatusCode::OK);
        assert!(requests[0].contains("authorization: Bearer old\r\n"));
        assert!(requests[1].contains("authorization: Bearer new\r\n"));
    }

    #[test]
    fn renews_the_token_of_a_request_only_once() {
        let (status, requests) = tauri::async_runtime::block_on(post_with_refused_token(false));
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        assert_eq!(requests.len(), 2);
    }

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

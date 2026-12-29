//! Buffers HTTP request bodies for Android WebView requests. Because Android's WebView omits request
//! bodies from custom-protocol callbacks, pages send the body via a Tauri command first and reference
//! its ID in a request header (see `request.android.ts`).

use std::{
    collections::VecDeque,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use tauri::http::Request;

const HEADER: &str = "x-streamist-body";

/// Maximum number of buffered request bodies; oldest unclaimed entries are evicted first.
const WAITING: usize = 64;

static NEXT: AtomicU64 = AtomicU64::new(1);
static BODIES: Mutex<VecDeque<(String, Vec<u8>)>> = Mutex::new(VecDeque::new());

/// Buffers a request body and returns the token to pass in the request header.
#[tauri::command]
pub fn request_body(text: Option<String>, bytes: Option<Vec<u8>>) -> String {
    let id = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
    let body = text.map(String::into_bytes).or(bytes).unwrap_or_default();
    let mut bodies = BODIES.lock().expect("no holder panics");
    if bodies.len() == WAITING {
        bodies.pop_front();
    }
    bodies.push_back((id.clone(), body));
    id
}

/// Attaches the buffered body referenced by the request's header.
pub fn restore(request: &mut Request<Vec<u8>>) {
    let Some(id) = request.headers_mut().remove(HEADER) else {
        return;
    };
    let mut bodies = BODIES.lock().expect("no holder panics");
    if let Some(index) = bodies.iter().position(|(each, _)| id == *each)
        && let Some((_, body)) = bodies.remove(index)
    {
        *request.body_mut() = body;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_buffered_request_body_once() {
        let first = request_body(Some("{}".into()), None);
        let second = request_body(None, Some(vec![1, 2]));
        let body = |id: &str| {
            let mut request = Request::builder()
                .header(HEADER, id)
                .body(Vec::new())
                .unwrap();
            restore(&mut request);
            assert!(request.headers().is_empty());
            request.into_body()
        };
        assert_eq!(body(&second), [1, 2]);
        assert_eq!(body(&first), b"{}");
        assert!(body(&first).is_empty());
    }
}

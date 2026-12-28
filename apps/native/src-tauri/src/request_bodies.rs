//! Bodies of requests from pages on Android. Its WebView tells the app of a request without the body,
//! so pages hand it over by a command first, and the request names it in a header
//! (`request.android.ts` in the web app).

use std::{
    collections::VecDeque,
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

use tauri::http::Request;

const HEADER: &str = "x-streamist-body";

/// Bodies that may wait for their requests at a time; those of requests that never came go first.
const WAITING: usize = 64;

static NEXT: AtomicU64 = AtomicU64::new(1);
static BODIES: Mutex<VecDeque<(String, Vec<u8>)>> = Mutex::new(VecDeque::new());

/// Keeps a body, and returns what the request has to name it.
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

/// Gives a request the body that it names.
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
    fn gives_each_request_its_body_once() {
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

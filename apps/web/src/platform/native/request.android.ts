import type { SendRequest } from "@streamist/client/api-transport";
import { invoke } from "@tauri-apps/api/core";

/** Header carrying the ID of a request body pre-staged with the native host; see `request_bodies.rs`. */
const BODY_HEADER = "x-streamist-body";

/**
 * Sends an API request. Android's WebView strips request bodies from intercepted requests, so the
 * body is sent to the native host first.
 */
export const sendRequest: SendRequest = async (url, { body, ...init }) => {
  if (body === undefined || body === null) {
    return fetch(url, init);
  }
  const headers = new Headers(init.headers);
  let kept: { text: string } | { bytes: number[] };
  if (typeof body === "string") {
    kept = {
      text: body,
    };
  } else {
    // Infer the Content-Type header for the body just as `fetch` does.
    const read = new Response(body);
    const type = read.headers.get("content-type");
    if (type && !headers.has("content-type")) {
      headers.set("content-type", type);
    }
    kept = {
      bytes: [...new Uint8Array(await read.arrayBuffer())],
    };
  }
  headers.set(BODY_HEADER, await invoke<string>("request_body", kept));
  return fetch(url, {
    ...init,
    headers,
  });
};

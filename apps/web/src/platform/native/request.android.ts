import type { SendRequest } from "@streamist/client/api-transport";
import { invoke } from "@tauri-apps/api/core";

/** Names the body that the host was given for a request; see `request_bodies.rs`. */
const BODY_HEADER = "x-streamist-body";

/**
 * Sends a request to the API. The WebView of Android tells the host of a request without its body, so
 * the host gets that first.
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
    // Tells the type of a body as `fetch` would.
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

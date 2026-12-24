import type { Config } from "@sveltejs/kit/vite";

type CspDirectives = NonNullable<Config["csp"]>["directives"];
type CspSource = NonNullable<NonNullable<CspDirectives>["script-src"]>[number];

/**
 * Svelte's server rendering gives an `<img>` with spread attributes `onload` and `onerror`
 * attributes with exactly this source, which keep a load or error that happens before hydration.
 * `'unsafe-hashes'` admits an inline handler only when its source has one of the listed hashes.
 */
const svelteEventReplay: CspSource[] = [
  "unsafe-hashes",
  "sha256-7dQwUgLau1NFCCGjfn9FsYptB6ZtWxJin6VohGIu20I=",
];

/**
 * What an import needs: files are uploaded straight to the instance's bucket, whose account no
 * build knows, and hashed with WebAssembly before.
 */
const uploadTarget = "https://*.r2.cloudflarestorage.com";
/**
 * The image viewer shows an image's original file, which only the bucket holds: the instance
 * links to it with a presigned URL, as it does for exports, rather than serving the bytes itself.
 */
const originalImages = uploadTarget;
const uploadHashing = "wasm-unsafe-eval";

export function streamistCspDirectives(target: "web" | "native"): CspDirectives {
  if (target === "native") {
    // The Tauri window loads pages from the app's own URI scheme. Tauri IPC and the
    // privileged image protocol are the only other origins the page may reach: the host makes
    // every request to the account's server, and has the connection to its playback hub.
    return {
      "default-src": ["self"],
      "base-uri": ["none"],
      "child-src": ["none"],
      "connect-src": ["self", "ipc:", "http://ipc.localhost", uploadTarget],
      "font-src": ["self", "data:", "blob:"],
      "form-action": ["self"],
      "frame-ancestors": ["none"],
      "frame-src": ["none"],
      "img-src": [
        "self",
        "data:",
        "blob:",
        "streamist-media:",
        "http://streamist-media.localhost",
        originalImages,
      ],
      "manifest-src": ["self"],
      "media-src": ["self", "data:", "blob:"],
      "object-src": ["none"],
      "script-src": ["self", uploadHashing, ...svelteEventReplay],
      "style-src": ["self", "unsafe-inline"],
      "worker-src": ["self"],
    };
  }
  return {
    "default-src": ["self"],
    "base-uri": ["self"],
    "child-src": ["self"],
    "connect-src": [
      "self",
      uploadTarget,
      "https://cloudflareinsights.com",
      "https://challenges.cloudflare.com",
    ],
    "font-src": ["self", "data:", "blob:"],
    "form-action": ["self"],
    "frame-ancestors": ["none"],
    "frame-src": ["self", "https://challenges.cloudflare.com"],
    // Placeholder artwork and the play/pause mask are generated as data URLs.
    "img-src": ["self", "data:", "blob:", originalImages],
    "manifest-src": ["self"],
    "media-src": ["self", "data:", "blob:"],
    "object-src": ["none"],
    "script-src": [
      "self",
      uploadHashing,
      ...svelteEventReplay,
      "https://static.cloudflareinsights.com",
      "https://challenges.cloudflare.com",
    ],
    "style-src": ["self", "unsafe-inline"],
    "worker-src": ["self"],
  };
}

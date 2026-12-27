import type { Config } from "@sveltejs/kit/vite";

type CspDirectives = NonNullable<NonNullable<Config["csp"]>["directives"]>;
type CspSource = NonNullable<CspDirectives["script-src"]>[number];

/**
 * Svelte SSR emits inline `onload` and `onerror` handlers with this exact source on `<img>`
 * elements with spread attributes to capture events fired before hydration.
 * `'unsafe-hashes'` permits only inline event handlers matching the listed hashes.
 */
const svelteEventReplay: CspSource[] = [
  "unsafe-hashes",
  "sha256-7dQwUgLau1NFCCGjfn9FsYptB6ZtWxJin6VohGIu20I=",
];

/**
 * Required for imports: files are hashed in WebAssembly and uploaded directly to the instance's
 * R2 bucket (whose account subdomain is not known at build time).
 */
const uploadTarget = "https://*.r2.cloudflarestorage.com";
/**
 * The image viewer loads original image files directly from the R2 bucket via presigned URLs
 * (same pattern as exports) rather than proxying the bytes through the API.
 */
const originalImages = uploadTarget;
const uploadHashing = "wasm-unsafe-eval";

export function streamistCspDirectives(target: "web" | "native"): CspDirectives {
  if (target === "native") {
    // The Tauri window loads pages from the app's custom URI scheme. Tauri IPC and the
    // privileged image protocol are the only other origins the page may reach; the native host
    // proxies all API requests and owns the playback hub connection.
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

/**
 * @param {"web" | "native"} target
 * @returns {NonNullable<import("@sveltejs/kit/vite").Config["csp"]>["directives"]}
 */
export function streamistCspDirectives(target) {
  if (target === "native") {
    // The Tauri window loads pages from the app's own URI scheme. Tauri IPC and the
    // privileged image protocol are the only other origins the page may reach.
    return {
      "default-src": ["self"],
      "base-uri": ["none"],
      "child-src": ["none"],
      "connect-src": ["self", "ipc:", "http://ipc.localhost"],
      "font-src": ["self", "data:", "blob:"],
      "form-action": ["self"],
      "frame-ancestors": ["none"],
      "frame-src": ["none"],
      "img-src": ["self", "data:", "blob:", "streamist-media:", "http://streamist-media.localhost"],
      "manifest-src": ["self"],
      "media-src": ["self", "data:", "blob:"],
      "object-src": ["none"],
      "script-src": ["self"],
      "style-src": ["self", "unsafe-inline"],
      "worker-src": ["self"],
    };
  }
  return {
    "default-src": ["self"],
    "base-uri": ["self"],
    "child-src": ["self"],
    "connect-src": ["self", "https://cloudflareinsights.com", "https://challenges.cloudflare.com"],
    "font-src": ["self", "data:", "blob:"],
    "form-action": ["self"],
    "frame-ancestors": ["none"],
    "frame-src": ["self", "https://challenges.cloudflare.com"],
    // Placeholder artwork and the play/pause mask are generated as data URLs.
    "img-src": ["self", "data:", "blob:"],
    "manifest-src": ["self"],
    "media-src": ["self", "data:", "blob:"],
    "object-src": ["none"],
    "script-src": [
      "self",
      "https://static.cloudflareinsights.com",
      "https://challenges.cloudflare.com",
    ],
    "style-src": ["self", "unsafe-inline"],
    "worker-src": ["self"],
  };
}

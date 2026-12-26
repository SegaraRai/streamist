import type { PlaybackDeviceKind } from "@streamist/core/playback";

/** What kind of device a page runs on, as other devices list it. */
export function playbackDeviceKind(
  platform: "web" | "native",
  userAgent: string,
): PlaybackDeviceKind {
  if (platform === "web") {
    return "web";
  }
  return /Android/u.test(userAgent) ? "android" : "windows";
}

/** A name other devices can tell this one by, until the account holder names it. */
export function defaultPlaybackDeviceName(kind: PlaybackDeviceKind, userAgent: string): string {
  if (kind === "android") {
    return "Streamist for Android";
  }
  if (kind === "windows") {
    return "Streamist for Windows";
  }
  const browser = /Edg\//u.test(userAgent)
    ? "Edge"
    : /Firefox\//u.test(userAgent)
      ? "Firefox"
      : /Chrome\//u.test(userAgent)
        ? "Chrome"
        : /Safari\//u.test(userAgent)
          ? "Safari"
          : "Browser";
  const system = /Android/u.test(userAgent)
    ? "Android"
    : /iPhone|iPad/u.test(userAgent)
      ? "iOS"
      : /Windows/u.test(userAgent)
        ? "Windows"
        : /Mac OS X/u.test(userAgent)
          ? "macOS"
          : /Linux/u.test(userAgent)
            ? "Linux"
            : null;
  return system ? `${browser} on ${system}` : browser;
}

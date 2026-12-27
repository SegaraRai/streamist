import type { PlaybackDeviceKind } from "@streamist/core/playback";

/** Determines the playback device kind (`"web"`, `"android"`, or `"windows"`) from platform and user agent. */
export function playbackDeviceKind(
  platform: "web" | "native",
  userAgent: string,
): PlaybackDeviceKind {
  if (platform === "web") {
    return "web";
  }
  return /Android/u.test(userAgent) ? "android" : "windows";
}

/** Generates a default device display name from its kind and user agent until the user renames it. */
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

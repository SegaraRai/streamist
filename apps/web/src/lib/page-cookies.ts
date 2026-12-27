/**
 * Cookies written by the browser so SSR can render with the same client preferences and context.
 * Absent on a first visit.
 */
export const pageCookies = {
  /** Browser IANA time zone for SSR date formatting. */
  timeZone: "streamist_tz",
  /** Playback device ID used to distinguish local playback from remote devices. */
  device: "streamist_device",
  /** Non-default device settings; see `DeviceSettingsState`. */
  settings: "streamist_device_settings",
  /** Whether the viewport matches the wide Now Playing layout. */
  wide: "streamist_wide",
} as const;

export function writePageCookie(
  name: (typeof pageCookies)[keyof typeof pageCookies],
  value: string,
  path = "/",
  maxAge = 31_536_000,
): void {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=${path}; max-age=${String(maxAge)}; samesite=lax${
    location.protocol === "https:" ? "; secure" : ""
  }`;
}

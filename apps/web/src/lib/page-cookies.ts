/**
 * What the browser tells the server about itself, so that a page renders there as it will once it
 * runs here. The app state writes them; a first visit has none yet.
 */
export const pageCookies = {
  /** Its time zone, for dates. */
  timeZone: "streamist_tz",
  /** Its ID as a playback device, to tell what it plays itself from what another device plays. */
  device: "streamist_device",
  /** The settings of the device; see `DeviceSettingsState`. */
  settings: "streamist_device_settings",
  /** Whether its screen shows the wide layout of Now Playing. */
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

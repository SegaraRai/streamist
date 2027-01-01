/** Platforms with a downloadable native app. */
export type AppPlatform = "windows" | "android";

/** Detects the downloadable app platform from a browser user agent, or returns null if unsupported. */
export function downloadableAppFor(userAgent: string): AppPlatform | null {
  if (/Android/u.test(userAgent)) {
    return "android";
  }
  return /Windows NT/u.test(userAgent) ? "windows" : null;
}

const FILE_SUFFIXES: Record<AppPlatform, string> = {
  windows: "windows-x64-setup.exe",
  android: "android-arm64.apk",
};

/**
 * Returns the download URL for release `version`. Callers pass the server's version rather than
 * linking to the latest release so the app does not outpace the server.
 */
export function appDownloadUrl(platform: AppPlatform, version: string): string {
  return `https://github.com/SegaraRai/streamist/releases/download/v${version}/Streamist-v${version}-${FILE_SUFFIXES[platform]}`;
}

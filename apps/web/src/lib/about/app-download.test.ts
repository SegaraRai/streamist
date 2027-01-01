import { expect, test } from "vite-plus/test";

import { appDownloadUrl, downloadableAppFor } from "./app-download.ts";

test.each([
  [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    "windows",
  ],
  ["Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0", "windows"],
  [
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
    "android",
  ],
  ["Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0", "android"],
  [
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    null,
  ],
  [
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
    null,
  ],
  [
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    null,
  ],
  ["", null],
])("detects platform for %s as %s", (userAgent, platform) => {
  expect(downloadableAppFor(userAgent)).toBe(platform);
});

test("builds download URLs for the given release version", () => {
  expect(appDownloadUrl("windows", "1.2.3")).toBe(
    "https://github.com/SegaraRai/streamist/releases/download/v1.2.3/Streamist-v1.2.3-windows-x64-setup.exe",
  );
  expect(appDownloadUrl("android", "1.2.3")).toBe(
    "https://github.com/SegaraRai/streamist/releases/download/v1.2.3/Streamist-v1.2.3-android-arm64.apk",
  );
});

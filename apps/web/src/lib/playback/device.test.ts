import { describe, expect, it } from "vite-plus/test";

import { defaultPlaybackDeviceName, playbackDeviceKind } from "./device.ts";

const chromeOnWindows =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const safariOnIphone =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const androidWebView =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

describe("playback device", () => {
  it("derives default web device names from browser and OS", () => {
    expect(defaultPlaybackDeviceName("web", chromeOnWindows)).toBe("Chrome on Windows");
    expect(defaultPlaybackDeviceName("web", safariOnIphone)).toBe("Safari on iOS");
  });

  it("distinguishes Android, Windows, and web device kinds", () => {
    expect(playbackDeviceKind("native", androidWebView)).toBe("android");
    expect(playbackDeviceKind("native", chromeOnWindows)).toBe("windows");
    expect(playbackDeviceKind("web", androidWebView)).toBe("web");
  });
});

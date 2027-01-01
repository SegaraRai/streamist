import { DEFAULT_PLAYBACK_SETTINGS } from "@streamist/player";
import { expect, it } from "vite-plus/test";

import {
  DEFAULT_DEVICE_SETTINGS,
  deviceSettings,
  formatDeviceSettings,
  parseDeviceSettings,
  readDeviceSettings,
  type DeviceSettings,
} from "./device-settings.ts";

const chosen: DeviceSettings = {
  theme: "light",
  accentColor: "#7dd3fc",
  playbackQuality: "high",
  normalization: "track",
  gapless: false,
  shortcuts: false,
  conversion: "local",
  offlineAudioQuality: "high",
  offlineImageMaxWidth: 1600,
  imageView: "list",
  albumOrder: "-artist",
  playlistOrder: "recent",
  panelSizes: { version: 1, sidebarWidth: 320, playbackSidebarWidth: 420 },
  appLink: false,
  deviceName: "居間のPC",
  volume: 0.35,
};

it("falls back to defaults for missing or invalid values", () => {
  expect(DEFAULT_DEVICE_SETTINGS).toEqual({
    theme: "system",
    accentColor: null,
    playbackQuality: "low",
    normalization: "off",
    gapless: true,
    shortcuts: true,
    conversion: "cloud",
    offlineAudioQuality: "low",
    offlineImageMaxWidth: 960,
    imageView: "grid",
    albumOrder: "added",
    playlistOrder: "title",
    panelSizes: { version: 1, sidebarWidth: 232, playbackSidebarWidth: 400 },
    appLink: true,
    deviceName: null,
    volume: null,
  });
  for (const { parse } of Object.values(deviceSettings).filter(
    ({ key }) => key !== deviceSettings.deviceName.key,
  )) {
    expect(parse("?")).toEqual(parse(null));
  }
  // Devices may still store "auto", which was the default and played the same stream as "low".
  expect(deviceSettings.playbackQuality.parse("auto")).toBe("low");
  expect(deviceSettings.volume.parse("1.5")).toBeNull();
  expect(deviceSettings.volume.parse("0")).toBe(0);
});

it("reads global settings directly and account-scoped settings via keyOf", () => {
  const stored = new Map([
    ["streamist:color-scheme", "dark"],
    ["streamist:theme", "light"],
    ["account:streamist:playback-device-name", "Desk"],
    ["streamist:playback-device-name", "Another account's"],
  ]);
  const settings = readDeviceSettings(
    { getItem: (key) => stored.get(key) ?? null },
    (key) => `account:${key}`,
  );
  expect(settings).toEqual({ ...DEFAULT_DEVICE_SETTINGS, theme: "dark", deviceName: "Desk" });
});

it("serializes only non-default settings for the SSR cookie", () => {
  expect(formatDeviceSettings(DEFAULT_DEVICE_SETTINGS)).toBe("{}");
  expect(parseDeviceSettings(formatDeviceSettings(chosen))).toEqual(chosen);
  // Ensure serialized cookie stays well under the 4 KB limit even with maximum-length names.
  const longest = formatDeviceSettings({ ...chosen, deviceName: "音".repeat(80) });
  expect(encodeURIComponent(longest).length).toBeLessThan(2_000);
  for (const broken of [undefined, "", "{", "[]", "null", '{"theme":1}']) {
    expect(parseDeviceSettings(broken)).toEqual(DEFAULT_DEVICE_SETTINGS);
  }
});

it("matches DEFAULT_PLAYBACK_SETTINGS for shared playback defaults", () => {
  expect(DEFAULT_DEVICE_SETTINGS).toMatchObject(DEFAULT_PLAYBACK_SETTINGS);
});

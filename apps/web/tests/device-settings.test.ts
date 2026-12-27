import { afterEach, expect, it, vi } from "vite-plus/test";

import { DEFAULT_DEVICE_SETTINGS, parseDeviceSettings } from "#lib/settings/device-settings.ts";

import { deviceStub } from "./device-stub.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Mocks browser storage and cookies; `otherTab` simulates a `storage` event from another tab. */
function browser(stored: Record<string, string>) {
  const values = new Map(Object.entries(stored));
  const page = { cookie: "" };
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
  const events = new EventTarget();
  vi.stubGlobal("window", events);
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", { protocol: "https:" });
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0" });
  return {
    values,
    /** Parses the device settings cookie most recently written by the page. */
    told: () =>
      parseDeviceSettings(
        decodeURIComponent(/^streamist_device_settings=([^;]*)/u.exec(page.cookie)?.[1] ?? ""),
      ),
    otherTab: (key: string, value: string) => {
      values.set(key, value);
      events.dispatchEvent(
        Object.assign(new Event("storage"), {
          key,
          storageArea: storage,
        }),
      );
    },
  };
}

it("renders with SSR-seeded settings, then switches to localStorage values on start", () => {
  const { told } = browser({ "streamist:color-scheme": "dark", "streamist:device:volume": "0.4" });
  const device = deviceStub();
  const known = {
    ...DEFAULT_DEVICE_SETTINGS,
    theme: "light" as const,
  };
  device.seed(known, "Chrome on Windows");
  expect(device.values).toBe(known);
  expect(device.deviceName).toBe("Chrome on Windows");

  device.start();
  expect(device.values).toMatchObject({
    theme: "dark",
    volume: 0.4,
  });
  // Cookie is updated so subsequent SSR requests render with the stored settings immediately.
  expect(told()).toEqual(device.values);
  device.seed(known, "");
  expect(device.values.theme).toBe("dark");
});

it("falls back to the OS device name until a custom device name is set", () => {
  browser({});
  const device = deviceStub();
  device.seed(DEFAULT_DEVICE_SETTINGS, "居間のPC");
  device.start();
  expect(device.deviceName).toBe("居間のPC");
  device.set("deviceName", "Desk");
  expect(device.deviceName).toBe("Desk");

  // Sign-in pages start without SSR-seeded settings; the next page seeds them after hydration.
  browser({});
  const later = deviceStub();
  later.start();
  expect(later.deviceName).toBe("Chrome on Windows");
  later.seed(DEFAULT_DEVICE_SETTINGS, "居間のPC");
  expect(later.deviceName).toBe("居間のPC");
});

it("persists setting changes to localStorage and cookies, and syncs updates from other tabs", () => {
  const { values, told, otherTab } = browser({});
  const device = deviceStub();
  device.start();
  device.set("accentColor", "#7dd3fc");
  device.set("deviceName", "Desk");
  expect(values.get("streamist:accent-color")).toBe("#7dd3fc");
  expect(device.deviceName).toBe("Desk");
  expect(told()).toMatchObject({
    accentColor: "#7dd3fc",
    deviceName: "Desk",
  });
  device.set("accentColor", null);
  expect(values.has("streamist:accent-color")).toBe(false);

  const changed = vi.fn();
  const stop = device.watch(changed);
  otherTab("streamist:device:playback-quality", "high");
  expect(device.values.playbackQuality).toBe("high");
  expect(changed).toHaveBeenCalledWith(
    expect.objectContaining({
      playbackQuality: "low",
    }),
  );
  expect(told().playbackQuality).toBe("high");
  stop();
  otherTab("streamist:device:playback-quality", "low");
  expect(changed).toHaveBeenCalledTimes(1);
});

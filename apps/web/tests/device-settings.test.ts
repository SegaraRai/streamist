import { afterEach, expect, it, vi } from "vite-plus/test";

import { DEFAULT_DEVICE_SETTINGS, parseDeviceSettings } from "#lib/settings/device-settings.ts";

import { deviceStub } from "./device-stub.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A browser that stores these values; `otherTab` changes one as another tab would. */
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
    /** What the server would read from the cookie the page wrote last. */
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

it("renders with what the server knew, and then with what the device stores", () => {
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
  // The next page renders right from the start.
  expect(told()).toEqual(device.values);
  device.seed(known, "");
  expect(device.values.theme).toBe("dark");
});

it("goes by the name its system gave it until it is given one", () => {
  browser({});
  const device = deviceStub();
  device.seed(DEFAULT_DEVICE_SETTINGS, "居間のPC");
  device.start();
  expect(device.deviceName).toBe("居間のPC");
  device.set("deviceName", "Desk");
  expect(device.deviceName).toBe("Desk");

  // The page to sign in on starts without what the server knows; the one after it brings it.
  browser({});
  const later = deviceStub();
  later.start();
  expect(later.deviceName).toBe("Chrome on Windows");
  later.seed(DEFAULT_DEVICE_SETTINGS, "居間のPC");
  expect(later.deviceName).toBe("居間のPC");
});

it("stores a change, tells the server, and follows another tab", () => {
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
      playbackQuality: "auto",
    }),
  );
  expect(told().playbackQuality).toBe("high");
  stop();
  otherTab("streamist:device:playback-quality", "low");
  expect(changed).toHaveBeenCalledTimes(1);
});

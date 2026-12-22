import { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";

/** The settings of a device that has none stored, of the only account of its origin. */
export const deviceStub = () =>
  new DeviceSettingsState({
    key: (name) => name,
    href: (path) => path,
  });

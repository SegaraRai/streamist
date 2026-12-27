import { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";

/** Creates a `DeviceSettingsState` stub with unscoped browser storage keys and paths. */
export const deviceStub = () =>
  new DeviceSettingsState({
    key: (name) => name,
    href: (path) => path,
  });

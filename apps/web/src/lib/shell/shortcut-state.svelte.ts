import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";

/** Whether this device uses keyboard shortcuts, and whether their list is open. */
export class ShortcutState {
  readonly #device: DeviceSettingsState;

  listOpen = $state(false);

  constructor(device: DeviceSettingsState) {
    this.#device = device;
  }

  get enabled(): boolean {
    return this.#device.values.shortcuts;
  }

  set enabled(enabled: boolean) {
    this.#device.set("shortcuts", enabled);
  }
}

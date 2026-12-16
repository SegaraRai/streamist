import { browser } from "$app/env";

import { storedShortcutsEnabled, storeShortcutsEnabled } from "#lib/settings/device-settings.ts";

/** Whether this device uses keyboard shortcuts, and whether their list is open. */
export class ShortcutState {
  #enabled = $state(browser ? storedShortcutsEnabled() : true);
  listOpen = $state(false);

  get enabled(): boolean {
    return this.#enabled;
  }

  set enabled(enabled: boolean) {
    this.#enabled = enabled;
    storeShortcutsEnabled(enabled);
  }
}

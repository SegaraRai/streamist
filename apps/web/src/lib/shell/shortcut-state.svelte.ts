import { browser } from "$app/env";

import {
  shortcutsKey,
  storedShortcutsEnabled,
  storeShortcutsEnabled,
} from "#lib/settings/device-settings.ts";
import { watchStorage } from "#lib/storage-sync.ts";

/** Whether this device uses keyboard shortcuts, and whether their list is open. */
export class ShortcutState {
  #enabled = $state(browser ? storedShortcutsEnabled() : true);
  listOpen = $state(false);

  constructor() {
    // Lives as long as the page, as the app state that holds it does.
    watchStorage(shortcutsKey, () => {
      this.#enabled = storedShortcutsEnabled();
    });
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  set enabled(enabled: boolean) {
    this.#enabled = enabled;
    storeShortcutsEnabled(enabled);
  }
}

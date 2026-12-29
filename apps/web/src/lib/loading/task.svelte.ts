import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { untrack } from "svelte";

import { errorMessage, type UiMessage } from "#lib/i18n.ts";

/** Manages a single user-triggered async action (e.g. form submission), preventing concurrent runs and tracking errors. */
export class Task {
  #running = $state(false);
  /** Shown until the next run, or until it is set to null. */
  error = $state.raw<UiMessage | null>(null);

  get running(): boolean {
    return this.#running;
  }

  /**
   * Runs `action` if not already running. Returns whether it succeeded; on error, sets `error` to
   * the user-facing error message or `failure` as a fallback.
   */
  async run(
    action: () => void | Promise<void>,
    failure: MessageDescriptor = msg`The operation failed`,
  ): Promise<boolean> {
    if (untrack(() => this.#running)) {
      return false;
    }
    this.#running = true;
    this.error = null;
    try {
      await action();
      return true;
    } catch (cause) {
      this.error = errorMessage(cause, failure);
      return false;
    } finally {
      this.#running = false;
    }
  }
}

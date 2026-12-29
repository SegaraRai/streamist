import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { untrack } from "svelte";

import { errorMessage, type UiMessage } from "#lib/i18n.ts";

/** Something that the user has done, such as saving a form: one at a time, with what went wrong. */
export class Task {
  #running = $state(false);
  /** Shown until the next run, or until it is set to null. */
  error = $state.raw<UiMessage | null>(null);

  get running(): boolean {
    return this.#running;
  }

  /**
   * Runs `action`, unless one runs already. Returns whether it succeeded; otherwise `error` tells
   * why, in the words of `failure` where the error has none for the user.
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

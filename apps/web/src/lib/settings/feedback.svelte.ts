import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { getContext, setContext } from "svelte";

const KEY = Symbol("settings-feedback");

/**
 * What the settings page tells after an action: one message at a time, shown at the top of the
 * page. A success goes on its own after a while; a failure stays until it is read.
 */
export class SettingsFeedback {
  message = $state<{
    text: MessageDescriptor;
    failed: boolean;
  } | null>(null);

  succeed(text: MessageDescriptor): void {
    this.message = {
      text,
      failed: false,
    };
  }

  fail(text: MessageDescriptor = msg`The operation failed`): void {
    this.message = {
      text,
      failed: true,
    };
  }

  clear(): void {
    this.message = null;
  }

  /** Runs an action and says how it went. */
  async run(action: () => Promise<void>, success: MessageDescriptor): Promise<void> {
    this.clear();
    try {
      await action();
      this.succeed(success);
    } catch {
      this.fail();
    }
  }
}

export function setSettingsFeedback(feedback: SettingsFeedback): SettingsFeedback {
  return setContext(KEY, feedback);
}

export function useSettingsFeedback(): SettingsFeedback {
  return getContext<SettingsFeedback>(KEY);
}

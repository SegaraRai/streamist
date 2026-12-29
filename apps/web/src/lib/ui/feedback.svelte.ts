import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { getContext, setContext } from "svelte";

import { LocalizedError } from "#lib/i18n.ts";

const KEY = Symbol("page-feedback");

/**
 * Page-level status banner state (e.g. for Settings or Trash): displays one message at a time at
 * the top of the page. Success messages auto-dismiss; error messages persist until dismissed.
 */
export class PageFeedback {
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

  /**
   * Executes `action` and displays `success` on completion, or the user-facing error message
   * (falling back to a generic failure message) on error.
   */
  async run(action: () => Promise<void>, success: MessageDescriptor): Promise<void> {
    this.clear();
    try {
      await action();
      this.succeed(success);
    } catch (error) {
      this.fail(error instanceof LocalizedError ? error.descriptor : undefined);
    }
  }
}

export function setPageFeedback(feedback: PageFeedback): PageFeedback {
  return setContext(KEY, feedback);
}

export function usePageFeedback(): PageFeedback {
  return getContext<PageFeedback>(KEY);
}

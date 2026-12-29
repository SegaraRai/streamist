import type { Attachment } from "svelte/attachments";

/** The open edit forms of the app and the question asked before their changes are discarded. */
export class UnsavedChanges {
  #drafts = $state.raw<readonly EditDraft[]>([]);
  /** Discards the changes that the user is being asked about; null while nothing is asked. */
  asked = $state.raw<(() => void) | null>(null);

  /** An open form whose values differ from the saved ones. */
  get draft(): EditDraft | undefined {
    return this.#drafts.find(({ changed }) => changed);
  }

  add(draft: EditDraft): void {
    if (!this.#drafts.includes(draft)) {
      this.#drafts = [...this.#drafts, draft];
    }
  }

  remove(draft: EditDraft): void {
    if (this.#drafts.includes(draft)) {
      this.#drafts = this.#drafts.filter((other) => other !== draft);
    }
  }
}

/**
 * Tells whether the values of an edit form differ from the ones it was filled with, and asks before
 * its dialog closes with such changes. Buttons that dismiss the dialog must call `requestClose()`,
 * as `close()` closes it without asking.
 */
export class EditDraft {
  readonly #unsaved: UnsavedChanges;
  readonly #values: () => unknown;
  /** The values the form was filled with, or null while there is nothing to lose. */
  #filled = $state.raw<string | null>(null);
  readonly #current = $derived.by(() => (this.#filled === null ? null : this.#read()));
  #dialog: HTMLDialogElement | undefined;

  /** `values` returns what the form would save, in a form that JSON can represent. */
  constructor(unsaved: UnsavedChanges, values: () => unknown) {
    this.#unsaved = unsaved;
    this.#values = values;
  }

  get changed(): boolean {
    return this.#current !== this.#filled;
  }

  #read(): string {
    return JSON.stringify(this.#values());
  }

  /** Marks the current values as the saved ones; call it whenever the form is filled. */
  filled(): void {
    this.#filled = this.#read();
    this.#unsaved.add(this);
  }

  /** Forgets the form, as there is nothing left to save. */
  clear(): void {
    this.#filled = null;
    this.#unsaved.remove(this);
  }

  /** Runs `leave`, which closes the dialog by default, once no changes would be lost unasked. */
  leave(leave: () => void = () => this.#dialog?.close()): void {
    const discard = () => {
      this.clear();
      leave();
    };
    if (this.changed) {
      this.#unsaved.asked = discard;
    } else {
      discard();
    }
  }

  /** Attached to the dialog that holds the form. */
  readonly guard: Attachment<HTMLDialogElement> = (dialog) => {
    this.#dialog = dialog;
    const cancel = (event: Event) => {
      // A file input in the form has a `cancel` event of its own, which bubbles.
      if (event.target === dialog && event.cancelable && this.changed) {
        event.preventDefault();
        this.leave();
      }
    };
    const close = (event: Event) => {
      if (event.target === dialog) {
        this.clear();
      }
    };
    dialog.addEventListener("cancel", cancel);
    dialog.addEventListener("close", close);
    return () => {
      dialog.removeEventListener("cancel", cancel);
      dialog.removeEventListener("close", close);
      this.#dialog = undefined;
      this.clear();
    };
  };
}

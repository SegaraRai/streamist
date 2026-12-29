import { isEditConflict } from "#lib/api.ts";

interface Edit<T> {
  /** The saved value when the edit began. */
  readonly base: T;
  /** Version of `base`, for the server to refuse the edit if something else was saved since. */
  readonly version: number;
  readonly value: T;
}

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * The value of an input whose saved value may change at any time, such as on another device. It
 * follows the saved value until it is edited, and is then kept until it is saved or reset. Values
 * are compared as JSON.
 */
export class SyncedDraft<T> {
  readonly #saved: () => T;
  readonly #version: () => number;
  #edit = $state.raw<Edit<T> | null>(null);
  readonly #changed = $derived.by(
    () => this.#edit !== null && !same(this.#edit.value, this.#saved()),
  );
  readonly #outdated = $derived.by(
    () => this.#changed && this.#edit !== null && !same(this.#edit.base, this.#saved()),
  );

  /** `saved` and `version` are read reactively. Omit `version` if the last one to save wins. */
  constructor(saved: () => T, version: () => number = () => 0) {
    this.#saved = saved;
    this.#version = version;
  }

  get value(): T {
    return this.#edit ? this.#edit.value : this.#saved();
  }

  set value(value: T) {
    const saved = this.#saved();
    if (same(value, saved)) {
      // The edit was undone.
      this.reset();
      return;
    }
    const { base, version } =
      this.#edit && this.#changed
        ? this.#edit
        : {
            base: saved,
            version: this.#version(),
          };
    this.#edit = {
      base,
      version,
      value,
    };
  }

  /** Whether there is something to save. */
  get changed(): boolean {
    return this.#changed;
  }

  /** Whether something else was saved since the edit began. */
  get outdated(): boolean {
    return this.#outdated;
  }

  /** Discards the edit and shows the saved value. */
  reset(): void {
    this.#edit = null;
  }

  /**
   * Saves the value with `write`, whose result must be shown by `saved` once it resolves. If the
   * server refuses it because something else was saved, `reload` reads that and the edit is kept.
   */
  async save(
    write: (value: T, baseVersion: number) => Promise<void>,
    reload?: () => Promise<void>,
  ): Promise<void> {
    const { value } = this;
    const version = this.#outdated && this.#edit ? this.#edit.version : this.#version();
    try {
      await write(value, version);
    } catch (error) {
      if (isEditConflict(error)) {
        await reload?.();
      }
      throw error;
    }
    if (this.#edit?.value === value) {
      this.reset();
    }
  }
}

import { browser } from "$app/env";
import type { PublicJobSummary } from "@streamist/core/ingest";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import type { ConversionPlace } from "#lib/settings/device-settings.ts";
import { canConvertLocally, convertLocally, handOverOriginal } from "#platform/client";

import { commitUploadSource } from "./upload.ts";

/** Tracks active upload count and local vs. server transcoding configuration. */
export class ImportState {
  readonly #client: ClientContext;
  readonly #device: DeviceSettingsState;
  readonly #checked: Promise<void>;

  #uploads = $state(0);
  #canConvertLocally = $state(false);

  constructor(client: ClientContext, device: DeviceSettingsState) {
    this.#client = client;
    this.#device = device;
    this.#checked = browser
      ? canConvertLocally().then((can) => {
          this.#canConvertLocally = can;
        })
      : Promise.resolve();
  }

  /** True when closing the page would interrupt an active upload or discard queued files. */
  get isUploading(): boolean {
    return this.#uploads > 0;
  }

  /** Whether this platform supports local media conversion. */
  get canConvertLocally(): boolean {
    return this.#canConvertLocally;
  }

  get place(): ConversionPlace {
    return this.#device.values.conversion;
  }

  set place(place: ConversionPlace) {
    this.#device.set("conversion", place);
  }

  get convertsLocally(): boolean {
    return this.#canConvertLocally && this.place === "local";
  }

  /** Increments the active upload counter while `work` is executing. */
  async uploading<T>(work: () => Promise<T>): Promise<T> {
    this.#uploads += 1;
    try {
      return await work();
    } finally {
      this.#uploads -= 1;
    }
  }

  /** Hands an uploaded original blob to the native host when converting locally. */
  async handOver(sourceFileId: string, file: Blob): Promise<void> {
    await this.#checked;
    if (!this.convertsLocally) {
      return;
    }
    try {
      await handOverOriginal(this.#client, sourceFileId, file);
    } catch (error) {
      // Non-fatal: the native host will download the original from the server instead.
      console.error("The original could not be kept for its conversion", error);
    }
  }

  /** Commits uploaded source files as an import job using the configured conversion target. */
  async commit(sourceId: string, sourceFileIds: string[]): Promise<PublicJobSummary> {
    await this.#checked;
    const local = this.convertsLocally;
    const job = await commitUploadSource(
      this.#client,
      sourceId,
      sourceFileIds,
      local ? { transcode: "local" } : {},
    );
    if (local) {
      await convertLocally(this.#client, job.id, sourceFileIds);
    }
    return job;
  }

  /** Triggers local conversion for a retried job when local conversion is supported. */
  async resume(jobId: string): Promise<void> {
    await this.#checked;
    if (this.#canConvertLocally) {
      await convertLocally(this.#client, jobId, []);
    }
  }
}

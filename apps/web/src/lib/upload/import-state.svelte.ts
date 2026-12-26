import { browser } from "$app/env";
import type { PublicJobSummary } from "@streamist/core/ingest";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { DeviceSettingsState } from "#lib/settings/device-settings-state.svelte.ts";
import type { ConversionPlace } from "#lib/settings/device-settings.ts";
import { canConvertLocally, convertLocally, handOverOriginal } from "#platform/client";

import { commitUploadSource } from "./upload.ts";

/** Whether music is being uploaded, and where what was uploaded is converted. */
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

  /** Whether closing the page now would break off an upload, or lose files that wait for one. */
  get isUploading(): boolean {
    return this.#uploads > 0;
  }

  /** Whether this device can convert imports, so that there is a choice. */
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

  /** Counts `work` as an upload until it ends. */
  async uploading<T>(work: () => Promise<T>): Promise<T> {
    this.#uploads += 1;
    try {
      return await work();
    } finally {
      this.#uploads -= 1;
    }
  }

  /** Keeps an uploaded original on this device if it is to be converted here. */
  async handOver(sourceFileId: string, file: Blob): Promise<void> {
    await this.#checked;
    if (!this.convertsLocally) {
      return;
    }
    try {
      await handOverOriginal(this.#client, sourceFileId, file);
    } catch (error) {
      // The host then fetches it from the server.
      console.error("The original could not be kept for its conversion", error);
    }
  }

  /** Commits uploaded files as one import, and has it converted where this device is set to. */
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

  /** Goes on with a retried import, unless the server converts it. */
  async resume(jobId: string): Promise<void> {
    await this.#checked;
    if (this.#canConvertLocally) {
      await convertLocally(this.#client, jobId, []);
    }
  }
}

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import {
  deviceFull,
  filesMissing,
  folderUnavailable,
  notEnoughStorage,
} from "#lib/offline/offline-space.ts";
import type {
  CreateOfflineStore,
  OfflineSnapshot,
  OfflineStore,
  OfflineStoreListener,
  OfflineTrack,
} from "#lib/offline/offline-store.ts";

import { mediaPath } from "./media-url";

/** The profile an event of the host is about, and for `offline://failed` what went wrong. */
interface HostEvent {
  account: string;
  profile: string;
  reason: "full" | "missing" | null;
}

type HostError =
  | { kind: "full"; needed: number; free: number }
  | { kind: "unavailable" }
  | { kind: "failed" };

const isHostError = (error: unknown): error is HostError =>
  typeof error === "object" && error !== null && "kind" in error;

/** The track with paths, which name the same files whatever the page loads them through. */
const hostTrack = ({ id, url, bytes, images }: OfflineTrack) => ({
  id,
  path: mediaPath(url),
  bytes,
  images: images.map(mediaPath).toSorted(),
});

/**
 * The host owns the files, the record of them and the downloads, which go on whatever page the
 * window shows. This only passes on what the user chose and what the host reports.
 */
class NativeOfflineStore implements OfflineStore {
  readonly #scope: { account: string | null; profile: string };
  readonly #unlisten: UnlistenFn[] = [];
  #listener: OfflineStoreListener | null = null;
  #snapshot: OfflineSnapshot = { saved: [], waiting: [] };
  #reading = false;
  #readAgain = false;

  constructor(client: ClientContext) {
    this.#scope = {
      account: client.scope.account,
      profile: client.scope.profile ?? "owner",
    };
  }

  async start(listener: OfflineStoreListener): Promise<void> {
    this.#listener = listener;
    this.#unlisten.push(
      await this.#listen("offline://changed", () => {
        void this.#refresh();
      }),
      await this.#listen("offline://failed", ({ reason }) => {
        this.#listener?.failed(reason === "full" ? deviceFull : filesMissing);
      }),
    );
    await this.#read();
  }

  stop(): void {
    this.#listener = null;
    for (const unlisten of this.#unlisten.splice(0)) {
      unlisten();
    }
  }

  async save(tracks: readonly OfflineTrack[]): Promise<void> {
    try {
      await this.#invoke("offline_save", { tracks: tracks.map(hostTrack) });
    } catch (error) {
      if (isHostError(error) && error.kind === "full") {
        throw notEnoughStorage(error.needed, error.free);
      }
      if (isHostError(error) && error.kind === "unavailable") {
        throw folderUnavailable();
      }
      throw error;
    }
  }

  async remove(ids: readonly string[]): Promise<void> {
    await this.#invoke("offline_remove", { ids });
  }

  async cancel(): Promise<void> {
    await this.remove(this.#snapshot.waiting);
  }

  async clear(): Promise<void> {
    await this.remove(this.#ids());
  }

  async update(track: (id: string) => OfflineTrack | undefined): Promise<void> {
    const gone: string[] = [];
    const current: ReturnType<typeof hostTrack>[] = [];
    for (const id of this.#ids()) {
      const found = track(id);
      if (found) {
        current.push(hostTrack(found));
      } else {
        gone.push(id);
      }
    }
    await this.#invoke("offline_update", { gone, current });
  }

  #ids(): string[] {
    return [...this.#snapshot.saved.map(({ id }) => id), ...this.#snapshot.waiting];
  }

  #invoke<T = void>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    return invoke<T>(command, { ...this.#scope, ...args });
  }

  #listen(event: string, handle: (event: HostEvent) => void): Promise<UnlistenFn> {
    return listen<HostEvent>(event, ({ payload }) => {
      if (payload.account === this.#scope.account && payload.profile === this.#scope.profile) {
        handle(payload);
      }
    });
  }

  async #read(): Promise<void> {
    this.#snapshot = await this.#invoke<OfflineSnapshot>("offline_snapshot");
    this.#listener?.changed(this.#snapshot);
  }

  /** Reads the snapshot again, once for all changes that happen while it is being read. */
  async #refresh(): Promise<void> {
    this.#readAgain = true;
    if (this.#reading) {
      return;
    }
    this.#reading = true;
    try {
      while (this.#readAgain) {
        this.#readAgain = false;
        await this.#read();
      }
    } catch (error) {
      console.error("The offline record can no longer be followed", error);
    } finally {
      this.#reading = false;
    }
  }
}

export const createOfflineStore: CreateOfflineStore = (client) => new NativeOfflineStore(client);

/** The host removes the files itself when it signs the account out. */
export async function purgeOfflineFiles(_client: ClientContext, _userId: string): Promise<void> {}

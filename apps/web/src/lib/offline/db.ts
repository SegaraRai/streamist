import type { CueTextEncoding } from "@streamist/core/cue";
import type { CueAudioBinding } from "@streamist/core/ingest";
import type { PublicLibraryEntity } from "@streamist/core/library";
import type { LibraryCommandEnvelope } from "@streamist/core/management";
import type { SourceFileKind } from "@streamist/core/media";
import type { Play } from "@streamist/core/playback";
import Dexie, { type EntityTable } from "dexie";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";

import type { OfflineRecord } from "./offline-records.ts";
import { renameEditedLanguage, renameEntityLanguage } from "./rename-languages.ts";

export interface SyncState {
  key: "sync";
  userId: string;
  revision: number;
  updatedAt: string;
  /**
   * Release, revision, and policy when saved-track metadata was last synced. Absent on legacy
   * records where `entities` stored the full library.
   */
  savedAt?: string;
}

export interface StoredEntity {
  key: string;
  value: PublicLibraryEntity;
}

export interface PlayerState {
  key: "player";
  /** Serialized `PlaybackQueueWire`, validated on read. */
  queue: unknown;
  repeat: "off" | "all" | "one";
  shuffled: boolean;
  position: number;
  volume: number;
}

export interface UploadIntent {
  id: string;
  filename: string;
  mediaType: string;
  /** Released after completion; the remaining fields form the upload history entry. */
  file: Blob | null;
  status: "queued" | "uploading" | "paused" | "failed" | "completed";
  loaded: number;
  total: number;
  error: UiMessage | null;
  sourceId: string | null;
  sourceFileId: string | null;
  bundleCommitted: boolean;
  kind: SourceFileKind;
  cueBinding: CueAudioBinding | null;
  /** Track position within a CUE sheet in the same import, until the CUE sheet is uploaded and assigned an ID. */
  cueReference: Omit<CueAudioBinding, "cueSheetSourceFileId"> | null;
  textEncoding: CueTextEncoding | null;
  checkpoint: import("#lib/upload/upload.ts").UploadCheckpoint | null;
  createdAt: string;
  /** Tie-breaking order among files enqueued in the same batch. */
  order: number;
}

/** Local playback history entry not yet synced to the server. */
export interface StoredPlay {
  id: string;
  /** 1 while playback is in progress, 0 once ended and ready to sync (IndexedDB cannot index booleans). */
  open: 0 | 1;
  savedAt: number;
  play: Play;
}

export class UserDatabase extends Dexie {
  entities!: EntityTable<StoredEntity, "key">;
  state!: EntityTable<SyncState, "key">;
  player!: EntityTable<PlayerState, "key">;
  uploads!: EntityTable<UploadIntent, "id">;
  commands!: EntityTable<LibraryCommandEnvelope, "commandId">;
  offline!: EntityTable<OfflineRecord, "id">;
  plays!: EntityTable<StoredPlay, "id">;

  constructor(userId: string) {
    super(`streamist-${userId}`);
    this.version(7).stores({
      entities: "&key",
      state: "&key",
      player: "&key",
      uploads: "&id,status",
      commands: "&commandId,createdAt",
      offline: "&id",
      plays: "&id,open",
    });
    // Up to v0.12, `titleLanguage` and `nameLanguage` were both `language`.
    this.version(8).upgrade(async (transaction) => {
      await transaction
        .table<StoredEntity>("entities")
        .toCollection()
        .modify(({ value }) => {
          renameEntityLanguage(value);
        });
      await transaction
        .table<LibraryCommandEnvelope>("commands")
        .toCollection()
        .modify(({ command }) => {
          renameEditedLanguage(command);
        });
    });
  }
}

/** Open Dexie instances keyed by scoped storage ID. */
const open = new Map<string, UserDatabase>();

export function databaseFor(client: ClientContext, userId: string): UserDatabase {
  const storageId = client.profileKey(userId);
  let db = open.get(storageId);
  if (!db) {
    db = new UserDatabase(storageId);
    open.set(storageId, db);
  }
  return db;
}

export async function purgeUserDatabase(client: ClientContext, id: string): Promise<void> {
  const userId = client.key(id);
  for (const [storageId, db] of open) {
    if (storageId.startsWith(`${userId}:`)) {
      db.close();
      open.delete(storageId);
    }
  }
  const names = await Dexie.getDatabaseNames();
  await Promise.all(
    names
      .filter((name) => name.startsWith(`streamist-${userId}:`))
      .map((name) => Dexie.delete(name)),
  );
}

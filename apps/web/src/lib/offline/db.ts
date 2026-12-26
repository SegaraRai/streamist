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

export interface SyncState {
  key: "sync";
  userId: string;
  revision: number;
  updatedAt: string;
  /** The release that saved the library whole, as entities may gain fields in a later one. */
  release?: string;
  /** The profile's policy when it was saved, whose changes bring no new revision. */
  policyRevision?: number | null;
}

export interface StoredEntity {
  key: string;
  entityType: PublicLibraryEntity["entityType"];
  entityId: string;
  value: PublicLibraryEntity;
  revision: number;
}

export interface PlayerState {
  key: "player";
  /** A `PlaybackQueueWire`; checked when read. */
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
  /** The place in the CUE sheet of the same import, until that is uploaded and can be named. */
  cueReference: Omit<CueAudioBinding, "cueSheetSourceFileId"> | null;
  textEncoding: CueTextEncoding | null;
  checkpoint: import("#lib/upload/upload.ts").UploadCheckpoint | null;
  createdAt: string;
  /** The place among the files that were added at the same time. */
  order: number;
}

/** A play of this device that the server does not have yet. */
export interface StoredPlay {
  id: string;
  /** 1 while it lasts, 0 once it ended and is to be sent; IndexedDB indexes no booleans. */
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
    this.version(6).stores({
      entities: "&key,entityType,entityId,revision",
      state: "&key,userId,revision",
      player: "&key",
      uploads: "&id,status,createdAt",
      commands: "&commandId,createdAt,baseRevision",
      offline: "&id",
      plays: "&id,open",
    });
  }
}

/** Open databases by storage id. Each scope opens its own; none is the current one. */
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

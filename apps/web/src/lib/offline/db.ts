import type {
  CueAudioBinding,
  CueTextEncoding,
  LibraryCommandEnvelope,
  PublicLibraryEntity,
  SourceFileKind,
} from "@streamist/core";
import Dexie, { type EntityTable } from "dexie";

import type { ClientContext } from "#lib/client-context.svelte.ts";
import type { UiMessage } from "#lib/i18n.ts";

import type { OfflineRecord } from "./offline-records";

export interface SyncState {
  key: "sync";
  userId: string;
  revision: number;
  updatedAt: string;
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
  queueIds: string[];
  currentId: string | null;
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
  sourceFileId?: string | null;
  bundleCommitted?: boolean;
  kind: SourceFileKind;
  cueBinding: CueAudioBinding | null;
  textEncoding?: CueTextEncoding | null;
  checkpoint: import("../upload/upload").UploadCheckpoint | null;
  createdAt: string;
}

export class UserDatabase extends Dexie {
  entities!: EntityTable<StoredEntity, "key">;
  state!: EntityTable<SyncState, "key">;
  player!: EntityTable<PlayerState, "key">;
  uploads!: EntityTable<UploadIntent, "id">;
  commands!: EntityTable<LibraryCommandEnvelope, "commandId">;
  offline!: EntityTable<OfflineRecord, "id">;

  constructor(userId: string) {
    super(`streamist-${userId}`);
    this.version(1).stores({
      entities: "&key,entityType,entityId,revision",
      state: "&key,userId,revision",
      outbox: "&mutationId,createdAt,baseRevision",
      receipts: "&mutationId,revision,outcome",
      events: "&revision,&eventId,mutationId",
      player: "&key",
    });
    this.version(2).stores({
      entities: "&key,entityType,entityId,revision",
      state: "&key,userId,revision",
      outbox: "&mutationId,createdAt,baseRevision",
      receipts: "&mutationId,revision,outcome",
      events: "&revision,&eventId,mutationId",
      player: "&key",
      uploads: "&id,status,createdAt",
    });
    this.version(3).stores({
      entities: "&key,entityType,entityId,revision",
      state: "&key,userId,revision",
      outbox: "&mutationId,createdAt,baseRevision",
      receipts: "&mutationId,revision,outcome",
      events: "&revision,&eventId,mutationId",
      player: "&key",
      uploads: "&id,status,createdAt",
      commands: "&commandId,createdAt,baseRevision",
    });
    this.version(4).stores({
      outbox: null,
      receipts: null,
      events: null,
    });
    this.version(5).stores({
      offline: "&id",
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
    if (storageId === userId || storageId.startsWith(`${userId}:`)) {
      db.close();
      open.delete(storageId);
    }
  }
  const names = await Dexie.getDatabaseNames();
  await Promise.all(
    names
      .filter((name) => name === `streamist-${userId}` || name.startsWith(`streamist-${userId}:`))
      .map((name) => Dexie.delete(name)),
  );
}

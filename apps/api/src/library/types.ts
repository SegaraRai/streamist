import type { PublicLibraryEntity } from "@streamist/core/library";

export const KV_VALUE_SAFE_BYTES = 24_000_000;

export const SNAPSHOT_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Who calls the library, as the Worker authenticated them. */
export interface LibraryCaller {
  userId: string;
  /** The owner's display name, which names the owner profile. */
  ownerName: string;
  /** The profile the client views; null views the owner profile. */
  profileId: string | null;
  /** For the native app, the origin its media URLs must be made absolute against. */
  mediaOrigin: string | null;
}

export interface PublicSnapshotCache {
  revision: number;
  entities: PublicLibraryEntity[];
}

/** The library's JSON in UTF-8, as parts that each end between two entities. */
export type SnapshotParts = readonly Uint8Array[];

export interface DeliveredSnapshotCache {
  key: string;
  parts: SnapshotParts;
}

export interface SnapshotLoadResult {
  parts: SnapshotParts;
  source: "kv" | "origin";
}

export interface ReceiptRow {
  [key: string]: SqlStorageValue;
  receipt: string;
}

export interface SyncEventRow {
  [key: string]: SqlStorageValue;
  revision: number;
  operation: string;
}

export interface ProfileRow {
  [key: string]: SqlStorageValue;
  profile_id: string;
  name: string;
  kind: "owner" | "managed";
  default_visibility: "visible" | "hidden";
  policy_revision: number;
  created_at: number;
  updated_at: number;
}

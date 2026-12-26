import type { PublicLibraryEntity } from "@streamist/core/library";
import type { SourceFileKind } from "@streamist/core/media";

export const KV_VALUE_SAFE_BYTES = 24_000_000;

export const SNAPSHOT_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface EntityRow {
  [key: string]: SqlStorageValue;
  entity_type: string;
  entity_id: string;
  payload: string | null;
  revision: number;
  updated_at: number;
}

export type OrderedField = "entries";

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

export interface ImageRow {
  [key: string]: SqlStorageValue;
  image_id: string;
  owner_type: "album" | "artist" | "playlist";
  owner_id: string;
  user_id: string;
  name: string;
  role: "artwork" | "heroBackground" | null;
  source_file_id: string;
  width: number;
  height: number;
  palette_algorithm: "oklab-kmeans-v1";
  dominant_color: string;
  accent_color: string;
  palette_swatches_json: string;
  placeholder: string | null;
  created_at: string;
}

export interface SourceFileRow {
  [key: string]: SqlStorageValue;
  source_file_id: string;
  source_id: string;
  user_id: string;
  kind: SourceFileKind;
  filename: string;
  parent_source_file_id: string | null;
  cue_sheet_file_id: string | null;
  cue_file_index: number | null;
  cue_file_name: string | null;
  object_key: string | null;
  media_type: string;
  byte_size: number;
  sha256: string | null;
  crc32: number | null;
  media_info_json?: string | null;
  created_at: string;
}

export interface AudioVariantRow {
  [key: string]: SqlStorageValue;
  variant_id: string;
  user_id: string;
  track_id: string;
  purpose: "stream" | "download";
  format: string;
  duration_ms: number;
  object_key: string;
  media_type: string;
  byte_size: number;
  sha256: string;
  crc32: number;
  created_at: string;
}

export interface ImageVariantRow {
  [key: string]: SqlStorageValue;
  variant_id: string;
  user_id: string;
  image_id: string;
  purpose: "thumbnail" | "artwork";
  format: string;
  width: number;
  height: number;
  object_key: string;
  media_type: string;
  byte_size: number;
  sha256: string;
  crc32: number;
  created_at: string;
}

export interface OrderedRelationRow {
  [key: string]: SqlStorageValue;
  item_id: string;
  position: ArrayBuffer;
}

export interface SnapshotOrderedRelationRow extends OrderedRelationRow {
  owner_type: string;
  owner_id: string;
  field: OrderedField;
}

export interface SnapshotOrderGroupRow {
  [key: string]: SqlStorageValue;
  owner_type: string;
  owner_id: string;
  field: OrderedField;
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

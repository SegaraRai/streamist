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

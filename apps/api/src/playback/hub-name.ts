/**
 * Computes the playback hub Durable Object name for a library profile. The owner profile uses
 * `libraryName` directly to preserve pre-profile queues and devices; managed profiles append
 * `/<profileId>`. Because profile IDs are UUIDs and library names contain no `/`, names never collide.
 */
export function playbackHubName(libraryName: string, managedProfileId: string | null): string {
  return managedProfileId === null ? libraryName : `${libraryName}/${managedProfileId}`;
}

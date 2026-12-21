/**
 * The name of the playback hub that a profile of a library plays in. The owner's hub keeps the
 * library's own name, which every hub had before hubs were per profile, so the owner keeps the
 * queue and devices it had; a managed profile's hub adds the profile. Profile IDs are UUIDs and
 * library names hold no slash, so no two names meet.
 */
export function playbackHubName(libraryName: string, managedProfileId: string | null): string {
  return managedProfileId === null ? libraryName : `${libraryName}/${managedProfileId}`;
}

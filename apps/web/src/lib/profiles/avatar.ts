/**
 * What a profile's avatar is drawn from. The owner profile is the account itself, so it shows the
 * account's avatar wherever it appears; a managed profile has its own.
 */
export function profileAvatarId(
  profile: { id: string; kind: "owner" | "managed" },
  userId: string | null | undefined,
): string {
  return profile.kind === "owner" ? (userId ?? profile.id) : profile.id;
}

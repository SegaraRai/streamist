/**
 * Returns the seed ID used to render a profile's avatar. Owner profiles reuse the account's
 * user ID so they share the account avatar; managed profiles use their own profile ID.
 */
export function profileAvatarId(
  profile: { id: string; kind: "owner" | "managed" },
  userId: string | null | undefined,
): string {
  return profile.kind === "owner" ? (userId ?? profile.id) : profile.id;
}

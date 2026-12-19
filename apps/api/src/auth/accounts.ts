import clearSetupInvitations from "../accounts-db/auth/clear-setup-invitations.sql";
import findInvitation from "../accounts-db/auth/find-invitation.sql";
import insertSetupInvitation from "../accounts-db/auth/insert-setup-invitation.sql";
import registerAccount from "../accounts-db/auth/register-account.sql";
import findLibraryName from "../accounts-db/find-library-name.sql";

// Every account comes from a live single-use link: the setup link creates the owner while the
// instance has no accounts, and an invitation creates a member, under its username if it names
// one. The passkey insert in the same D1 batch fails its foreign key if this conditional insert
// loses a race or the link was replaced.
export { clearSetupInvitations, findInvitation, insertSetupInvitation, registerAccount };

/** Names the library Durable Object of an account, or null when the account does not exist. */
export async function libraryName(accounts: D1Database, userId: string): Promise<string | null> {
  const row = await findLibraryName.run(accounts, { userId });
  return row?.durable_object_name ?? null;
}

import findLibraryName from "../accounts-db/find-library-name.sql";

/** Returns the library Durable Object name for an account, or null when the account does not exist. */
export async function libraryName(accounts: D1Database, userId: string): Promise<string | null> {
  const row = await findLibraryName.run(accounts, { userId });
  return row?.durable_object_name ?? null;
}

import type { ClientContext } from "#lib/client-context.svelte.ts";

/** The client the page runs in. */
export const platform: "web" | "native" = "web";

/** Browsers keep the offline shell and downloaded media in a service worker. */
export const usesServiceWorker = true;

export function installPlatform(_client: ClientContext): void {
  // Browsers use the default fetch transport, media URLs, and Cache Storage downloads.
}

/** The path that opens `profile`. The browser's URLs do not name a profile. */
export async function openProfile(
  _client: ClientContext,
  _profile: string | null,
): Promise<string> {
  return "/";
}

export async function switchAccount(): Promise<void> {
  // Native only: the browser origin owns the account.
}

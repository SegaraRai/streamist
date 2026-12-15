import { fixturesEnabled, uuidV7 } from "#lib/api.ts";
import type { AppState } from "#lib/state.svelte.ts";

import type { AgentConfirmations } from "./agent-confirmations.svelte.ts";
import { pageModelContext, registerWebMcpTools } from "./webmcp.ts";

/**
 * Offers the agent tools through WebMCP while someone is signed in, for the account and profile
 * the page shows. Call it while a component initialises.
 */
export function offerAgentTools(app: AppState, confirmations: AgentConfirmations): void {
  $effect(() => {
    const context = pageModelContext();
    const user = app.user;
    const canManageLibrary = app.canManageLibrary;
    const instanceOwner = app.instanceOwner;
    const controller = new AbortController();
    if (context && user && !fixturesEnabled) {
      registerWebMcpTools(
        context,
        {
          // Each request names the profile selected when it is made.
          fetch: (path, init) => app.client.api.request(path, init),
          userId: user.id,
          newId: uuidV7,
          canManageLibrary,
          instanceOwner,
          confirm: (name, input) => confirmations.request(name, input),
          changed: () => app.sync(),
        },
        controller.signal,
      ).catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.warn("The browser refused the agent tools", error);
        }
      });
    }
    return () => {
      controller.abort();
      confirmations.declineAll();
    };
  });
}

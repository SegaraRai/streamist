import { uuidV7 } from "#lib/api.ts";
import type { AppState } from "#lib/state.svelte.ts";

import type { AgentConfirmations } from "./agent-confirmations.svelte.ts";
import { pageModelContext, registerWebMcpTools } from "./webmcp.ts";

/**
 * Registers WebMCP agent tools for the signed-in account and active profile while mounted.
 * Must be called during component initialization.
 */
export function offerAgentTools(app: AppState, confirmations: AgentConfirmations): void {
  $effect(() => {
    const context = pageModelContext();
    const user = app.user;
    const canManageLibrary = app.canManageLibrary;
    const instanceOwner = app.instanceOwner;
    const controller = new AbortController();
    if (context && user) {
      registerWebMcpTools(
        context,
        {
          // Each request uses the profile currently selected in the client context.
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

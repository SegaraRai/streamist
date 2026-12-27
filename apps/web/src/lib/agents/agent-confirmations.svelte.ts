import type { AgentToolName } from "@streamist/core/agent";

export interface AgentConfirmation {
  name: AgentToolName;
  input: unknown;
  settle(allowed: boolean): void;
}

/** Queue of WebMCP tool calls waiting for user confirmation, oldest first. */
export class AgentConfirmations {
  // Use $state.raw so settled calls can be matched by object identity without deep proxy wrapping.
  pending = $state.raw<AgentConfirmation[]>([]);

  /** Enqueues a confirmation request and resolves with whether the user approved it. */
  request(name: AgentToolName, input: unknown): Promise<boolean> {
    return new Promise((resolve) => {
      const confirmation: AgentConfirmation = {
        name,
        input,
        settle: (allowed) => {
          this.pending = this.pending.filter((entry) => entry !== confirmation);
          resolve(allowed);
        },
      };
      this.pending = [...this.pending, confirmation];
    });
  }

  /** Declines all pending confirmation requests, e.g. when tearing down agent tools. */
  declineAll(): void {
    for (const confirmation of this.pending) {
      confirmation.settle(false);
    }
  }
}

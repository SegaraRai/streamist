import type { AgentToolName } from "@streamist/core";

export interface AgentConfirmation {
  name: AgentToolName;
  input: unknown;
  settle(allowed: boolean): void;
}

/** Tool calls from an agent in the page that wait for the person to allow them, oldest first. */
export class AgentConfirmations {
  pending = $state<AgentConfirmation[]>([]);

  /** Resolves with whether the person allowed the call. */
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

  /** Declines every call still waiting, as when the page stops offering tools. */
  declineAll(): void {
    for (const confirmation of this.pending) {
      confirmation.settle(false);
    }
  }
}

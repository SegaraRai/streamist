import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

import type { BackupWorkflowParams, Env } from "../env.ts";
import { runBackup } from "./backups.ts";

/** Runs a backup that the instance owner started, which outlasts the request that starts it. */
export class BackupWorkflow extends WorkflowEntrypoint<Env, BackupWorkflowParams> {
  override async run(
    event: Readonly<WorkflowEvent<BackupWorkflowParams>>,
    step: WorkflowStep,
  ): Promise<void> {
    const { generation, startedAt } = event.payload;
    await step.do(
      "back up",
      {
        // The run records its own failure, which the owner sees and may start again.
        retries: {
          limit: 0,
          delay: "1 second",
        },
        timeout: "15 minutes",
      },
      () => runBackup(this.env, generation, startedAt),
    );
  }
}

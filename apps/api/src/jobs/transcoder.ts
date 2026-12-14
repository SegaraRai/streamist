import { Container, type StopParams } from "@cloudflare/containers";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";

export class Transcoder extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "2m";

  constructor(ctx: Container<Env>["ctx"], env: Env) {
    super(ctx, env);

    // One vCPU: encode ranges one at a time, and refuse sources that cannot finish within the
    // 900 s job timeout (about 0.04 CPU seconds per second of audio).
    this.envVars = {
      RELEASE_ID: env.TRANSCODER_RELEASE_ID ?? "local",
      MAX_CONCURRENCY: "1",
      AUDIO_WORKERS: "1",
      MAX_AUDIO_SECONDS: "14400",
    };
  }

  override onStart(): void {
    console.info(structuredLog("info", "container.started"));
  }

  override onStop(params: StopParams): void {
    console.info(
      structuredLog("info", "container.stopped", {
        exitCode: params.exitCode,
        reason: params.reason,
      }),
    );
  }

  override onError(error: unknown): never {
    console.error(structuredLog("error", "container.failed", diagnosticError(error)));
    throw error;
  }
}

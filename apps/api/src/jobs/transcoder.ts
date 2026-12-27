import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";

const PORT = 8080;

/** Idle timeout before stopping a Container, keeping it warm across consecutive import files. */
const IDLE_MILLIS = 2 * 60_000;
const START_MILLIS = 60_000;
const PROBE_MILLIS = 500;

/**
 * Minimum Cloudflare Container shape that provides a 6 GB scratch disk: at least 3 GiB memory per
 * vCPU and at most 2 GB disk per GiB memory.
 */
const INSTANCE = {
  vcpu: 1,
  memoryMib: 3072,
  diskMb: 6000,
};

const busy = () =>
  Response.json(
    {
      error: "busy",
    },
    {
      status: 429,
    },
  );

/** One transcoder Container, started on demand and given one job at a time. */
export class TranscoderContainer extends DurableObject<Env> {
  #starting: Promise<void> | null = null;
  #transcoding = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Inactivity timeouts do not persist when a deployment restarts this DO while a Container is running.
    if (ctx.container?.running) {
      void ctx.blockConcurrencyWhile(() => this.#container.setInactivityTimeout(IDLE_MILLIS));
    }
  }

  get #container(): Container {
    const { container } = this.ctx;
    if (!container) {
      throw new Error("The transcoder has no Container");
    }
    return container;
  }

  override async fetch(request: Request): Promise<Response> {
    const transcodes = request.method === "POST";
    if (transcodes && this.#transcoding) {
      return busy();
    }
    this.#transcoding ||= transcodes;
    try {
      await this.#ensureStarted(transcodes);
      return await this.#container.getTcpPort(PORT).fetch(request);
    } catch (error) {
      console.error(
        structuredLog("error", "container.failed", {
          ...diagnosticError(error),
          running: this.#container.running,
        }),
      );
      throw error;
    } finally {
      if (transcodes) {
        this.#transcoding = false;
      }
    }
  }

  async #ensureStarted(ownsContainer: boolean): Promise<void> {
    this.#starting ??= this.#start(ownsContainer).finally(() => {
      this.#starting = null;
    });
    await this.#starting;
  }

  async #start(ownsContainer: boolean): Promise<void> {
    const container = this.#container;
    const image = container.images.transcoder;
    if (!image) {
      throw new Error("The transcoder image is not configured");
    }
    if (container.running) {
      const current = (await container.inspect())?.image;
      // Deployments do not stop running Containers. Replace a Container running an older image
      // unless another request is actively transcoding on it.
      if (!current || current === image || (this.#transcoding && !ownsContainer)) {
        return;
      }
      await container.destroy();
    }
    container.start({
      image,
      instance: INSTANCE,
      enableInternet: true,
      env: {
        RELEASE_ID: this.env.TRANSCODER_RELEASE_ID ?? "local",
        // One vCPU: encode ranges one at a time, and refuse sources that cannot finish within the
        // 900 s job timeout (about 0.04 CPU seconds per second of audio).
        MAX_CONCURRENCY: "1",
        AUDIO_WORKERS: "1",
        MAX_AUDIO_SECONDS: "14400",
      },
    });
    await container.setInactivityTimeout(IDLE_MILLIS);
    await this.#waitUntilHealthy(container);
    console.info(structuredLog("info", "container.started"));
  }

  async #waitUntilHealthy(container: Container): Promise<void> {
    const deadline = Date.now() + START_MILLIS;
    for (;;) {
      const healthy = await container
        .getTcpPort(PORT)
        .fetch("http://container/healthz", {
          signal: AbortSignal.timeout(5_000),
        })
        .then(
          (response) => response.ok,
          () => false,
        );
      if (healthy) {
        return;
      }
      if (!container.running) {
        throw new Error("The transcoder Container stopped while starting");
      }
      if (Date.now() >= deadline) {
        // Destroy the unhealthy Container so subsequent requests do not treat it as ready.
        await container.destroy();
        throw new Error("The transcoder Container did not become healthy in time");
      }
      await scheduler.wait(PROBE_MILLIS);
    }
  }
}

/** The library assigns one slot. A busy Container may still be finishing an earlier lease. */
export async function postTranscoderJob(
  env: Env,
  userId: string,
  slot: number,
  body: string,
): Promise<Response | null> {
  const response = await env.TRANSCODERS.getByName(`${userId}/${String(slot)}`).fetch(
    "http://container/v1/jobs",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body,
    },
  );
  if (response.status !== 429) {
    return response;
  }
  await response.body?.cancel();
  return null;
}

/**
 * Computes retry delay (seconds) before polling for a free Container after `asked` attempts.
 * Short delays (~5–10 s) keep Containers utilized during typical imports; after 30 attempts
 * (~5 minutes), back off to 30–60 s since large imports have enough queued items to keep slots full.
 */
export function transcoderWaitSeconds(asked: number): number {
  return Math.floor((asked <= 30 ? 5 : 30) * (1 + Math.random()));
}

/**
 * Legacy Durable Object class superseded by {@link TranscoderContainer}. Retains no state or
 * behavior, but must remain exported so existing deployments do not delete its namespace while
 * old Container applications still reference it.
 */
export class Transcoder extends DurableObject<Env> {}

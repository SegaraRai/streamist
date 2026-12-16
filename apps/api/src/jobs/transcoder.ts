import { DurableObject } from "cloudflare:workers";

import type { Env } from "../env.ts";
import { diagnosticError } from "../ops/diagnostics.ts";
import { structuredLog } from "../ops/observability.ts";

const PORT = 8080;

/** How long an idle Container is kept, so that the next file of an import finds it warm. */
const IDLE_MILLIS = 2 * 60_000;
const START_MILLIS = 60_000;
const PROBE_MILLIS = 500;

/**
 * The smallest shape Cloudflare schedules for the 6 GB scratch disk: at least 3 GiB of memory per
 * vCPU and at most 2 GB of disk per GiB of memory.
 */
const INSTANCE = {
  vcpu: 1,
  memoryMib: 3072,
  diskMb: 6000,
};

/** Containers one account may keep busy at once; each transcodes one file at a time. */
export const CONTAINERS_PER_ACCOUNT = 4;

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
    // The timeout is not kept when a deployment restarts this object under a running Container.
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
      // Deployments leave running Containers alone. One of an earlier image is replaced unless
      // it is transcoding for a request other than this one.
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
        // Left running, it would be taken for a started one by the next request.
        await container.destroy();
        throw new Error("The transcoder Container did not become healthy in time");
      }
      await scheduler.wait(PROBE_MILLIS);
    }
  }
}

/**
 * Sends a job to the first free Container of the account, or returns null when all are busy. The
 * order is fixed, so a small import stays on one warm Container.
 */
export async function postTranscoderJob(
  env: Env,
  userId: string,
  body: string,
): Promise<Response | null> {
  for (let slot = 0; slot < CONTAINERS_PER_ACCOUNT; slot += 1) {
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
  }
  return null;
}

/**
 * How long to wait before asking for a free Container again, after asking `asked` times. Most files
 * take some ten seconds, so a Container must not stay free much longer than that; only the files of
 * a large import ask for over five minutes, and enough of them do to fill one at a longer interval.
 */
export function transcoderWaitSeconds(asked: number): number {
  return asked <= 30 ? 10 : 60;
}

/**
 * The class of the Container application that Cloudflare scheduled itself, replaced by
 * {@link TranscoderContainer}. It stores nothing and serves nothing, but removing it from an
 * instance would delete its namespace, which that instance's old application still refers to.
 */
export class Transcoder extends DurableObject<Env> {}

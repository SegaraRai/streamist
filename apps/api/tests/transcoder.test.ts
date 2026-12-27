import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import {
  TranscoderContainer,
  postTranscoderJob,
  transcoderWaitSeconds,
} from "../src/jobs/transcoder.ts";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    readonly ctx: DurableObjectState;
    readonly env: unknown;
    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));

beforeEach(() => {
  vi.stubGlobal("scheduler", { wait: async () => {} });
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A Container that answers health checks at the `healthyAfter`th and holds jobs until `finish`. */
function fakeContainer(options: { running?: string; healthyAfter?: number } = {}) {
  const jobs: Array<(response: Response) => void> = [];
  let image = options.running ?? null;
  let probes = 0;
  const started: string[] = [];
  const container = {
    get running() {
      return image !== null;
    },
    images: { transcoder: "new" },
    inspect: async () =>
      image === null
        ? null
        : {
            image,
            labels: {},
          },
    start: (startup: { image: string }) => {
      if (image !== null) {
        throw new Error("already running");
      }
      image = startup.image;
      started.push(image);
    },
    destroy: vi.fn(async () => {
      image = null;
    }),
    setInactivityTimeout: vi.fn(async () => {}),
    getTcpPort: () => ({
      fetch: async (input: string | Request) => {
        if (typeof input === "string") {
          probes += 1;
          if (probes < (options.healthyAfter ?? 1)) {
            throw new Error("connection refused");
          }
          return new Response("ok");
        }
        return input.method === "GET"
          ? new Response("ok")
          : new Promise<Response>((resolve) => jobs.push(resolve));
      },
    }),
  };
  const transcoder = new TranscoderContainer(
    {
      container,
      blockConcurrencyWhile: async (action: () => Promise<void>) => action(),
    } as unknown as DurableObjectState,
    {} as Env,
  );
  return {
    container,
    started,
    jobs,
    post: () =>
      transcoder.fetch(
        new Request("http://container/v1/jobs", {
          method: "POST",
        }),
      ),
    health: () => transcoder.fetch(new Request("http://container/healthz")),
  };
}

it("starts the Container once for concurrent requests and waits until healthy", async () => {
  const { started, container, health } = fakeContainer({ healthyAfter: 3 });
  const responses = await Promise.all([health(), health()]);
  expect(responses.map(({ status }) => status)).toEqual([200, 200]);
  expect(started).toEqual(["new"]);
  expect(container.setInactivityTimeout).toHaveBeenCalled();
});

it("rejects a second concurrent job with 429 and accepts the next after completion", async () => {
  const { jobs, post, health } = fakeContainer();
  const first = post();
  expect((await post()).status).toBe(429);
  expect((await health()).status).toBe(200);
  await vi.waitFor(() => expect(jobs).toHaveLength(1));
  jobs[0]!(new Response("done"));
  expect((await first).status).toBe(200);
  const next = post();
  await vi.waitFor(() => expect(jobs).toHaveLength(2));
  jobs[1]!(new Response("done"));
  expect((await next).status).toBe(200);
});

it("replaces a Container running an older image while keeping one on the current image", async () => {
  const stale = fakeContainer({ running: "old" });
  await stale.health();
  expect(stale.container.destroy).toHaveBeenCalledOnce();
  expect(stale.started).toEqual(["new"]);

  const current = fakeContainer({ running: "new" });
  await current.health();
  expect(current.container.destroy).not.toHaveBeenCalled();
  expect(current.started).toEqual([]);
});

it("sends a job to the account's assigned Container", async () => {
  const asked: string[] = [];
  const env = (free: number) =>
    ({
      TRANSCODERS: {
        getByName: (name: string) => ({
          fetch: async () => {
            asked.push(name);
            return new Response(null, {
              status: name === `user/${String(free)}` ? 200 : 429,
            });
          },
        }),
      },
    }) as unknown as Env;
  expect((await postTranscoderJob(env(1), "user", 1, "{}"))?.status).toBe(200);
  expect(asked).toEqual(["user/1"]);
  expect(await postTranscoderJob(env(-1), "user", 3, "{}")).toBeNull();
  expect(asked).toEqual(["user/1", "user/3"]);
});

it("polls for a free Container every 5–10s initially, then backs off to 30–60s", () => {
  for (const n of [1, 30, 31, 1439]) {
    const delay = transcoderWaitSeconds(n);
    expect(delay).toBeGreaterThanOrEqual(n <= 30 ? 5 : 30);
    expect(delay).toBeLessThan(n <= 30 ? 10 : 60);
  }
});

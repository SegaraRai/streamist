import { setTimeout as sleep } from "node:timers/promises";

import { credential, environmentTarget, readAccounts, selected, serverOrigin } from "./accounts.ts";
import { browserSession } from "./oauth.ts";

/** How commands reach the API: JSON requests, and uploads to presigned URLs. */
export interface Api {
  json(path: string, init?: { method?: string; body?: unknown }): Promise<unknown>;
  put(url: string, body: Uint8Array<ArrayBuffer>): Promise<{ etag: string }>;
}

export class HttpError extends Error {
  readonly status: number;
  readonly path: string;
  readonly body: string;

  constructor(status: number, path: string, body: string) {
    super(`Streamist HTTP ${String(status)} ${path}: ${body}`);

    this.status = status;
    this.path = path;
    this.body = body;
  }
}

/** Signs in with the named account, the selected one, or STREAMIST_ORIGIN/STREAMIST_ACCESS_TOKEN. */
export async function connect(name: string | undefined): Promise<{
  origin: URL;
  api: Api;
}> {
  const { origin, accessToken } = await credentials(name);
  return {
    origin,
    api: createApi(origin, accessToken),
  };
}

async function credentials(name: string | undefined) {
  const env = environmentTarget(name, process.env);
  if (env) {
    const server = env.origin;
    if (env.token) {
      const token = env.token;
      return {
        origin: server,
        accessToken: () => Promise.resolve(token),
      };
    }
    const session = browserSession(server, fetch);
    await session.authorize();
    return {
      origin: server,
      accessToken: () => session.access(),
    };
  }
  const entry = selected(await readAccounts(), name);
  const server = serverOrigin(entry.origin);
  const store = await credential(entry);
  const refresh = await store.getPassword();
  if (!refresh) {
    throw new Error("Signed out. Run streamist login " + entry.origin + " --account " + entry.name);
  }
  const session = browserSession(server, fetch, (value) => store.setPassword(value));
  await session.resume(refresh);
  return {
    origin: server,
    accessToken: () => session.access(),
  };
}

export function createApi(origin: URL, accessToken: () => Promise<string>): Api {
  return {
    async json(path, init = {}) {
      const url = new URL(path, origin);
      if (url.origin !== origin.origin) {
        throw new Error("Unexpected API origin");
      }
      let response: Response;
      for (let attempt = 0; ; attempt += 1) {
        response = await fetch(url, {
          method: init.method ?? (init.body === undefined ? "GET" : "POST"),
          redirect: "error",
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        });
        // A rate-limited request waits as long as the server asks, up to a minute, and is tried
        // again; a longer wait is the daily ceiling and fails.
        const seconds = Number(response.headers.get("retry-after") ?? "");
        if (response.status !== 429 || attempt >= 2 || !(seconds >= 0 && seconds <= 60)) {
          break;
        }
        process.stderr.write(`Too many requests; waiting ${String(seconds)} s before retrying.\n`);
        await sleep(Math.max(1, seconds) * 1_000);
      }
      if (!response.ok) {
        throw new HttpError(response.status, path, await response.text());
      }
      return response.status === 204 ? null : response.json();
    },
    async put(url, body) {
      for (let attempt = 1; ; attempt += 1) {
        const response = await fetch(url, {
          method: "PUT",
          redirect: "error",
          headers: {
            "cache-control": "private, max-age=14400, immutable",
          },
          body,
        });
        if (response.ok) {
          return {
            etag: response.headers.get("etag")?.replace(/^"|"$/gu, "") ?? "",
          };
        }
        if (attempt >= 3 || (response.status < 500 && response.status !== 429)) {
          throw new Error(`Upload failed with HTTP ${String(response.status)}`);
        }
        await sleep(500 * 2 ** attempt);
      }
    },
  };
}

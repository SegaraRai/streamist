import { setTimeout as sleep } from "node:timers/promises";

import { MEDIA_CACHE_CONTROL } from "@streamist/core/media";
import { retryAfter } from "@streamist/core/request-retry";

import {
  environmentTarget,
  readAccounts,
  selected,
  serverOrigin,
  type Account,
} from "./accounts.ts";
import { browserSession } from "./oauth.ts";
import { accountTokens } from "./tokens.ts";

/** How commands reach the API: JSON requests, and uploads to presigned URLs. */
export interface Api {
  json(path: string, init?: { method?: string; body?: unknown }): Promise<unknown>;
  put(url: string, body: Uint8Array<ArrayBuffer>): Promise<{ etag: string }>;
  /** The same API, with requests made as a profile of the account. */
  asProfile(profileId: string): Api;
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

/**
 * Signs in with the named account, the selected one, or STREAMIST_ORIGIN/STREAMIST_ACCESS_TOKEN;
 * the saved account, if any, says which profile it uses by default.
 */
export async function connect(name: string | undefined): Promise<{
  origin: URL;
  api: Api;
  account: Account | null;
}> {
  const { origin, accessToken, account } = await credentials(name);
  return {
    origin,
    api: createApi(origin, accessToken),
    account,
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
        account: null,
      };
    }
    const session = browserSession(server, fetch);
    await session.signIn();
    return {
      origin: server,
      accessToken: () => session.access(),
      account: null,
    };
  }
  const entry = selected(await readAccounts(), name);
  const server = serverOrigin(entry.origin);
  const tokens = await accountTokens(entry);
  if (!(await tokens.refreshToken())) {
    throw new Error("Signed out. Run streamist login " + entry.origin + " --account " + entry.name);
  }
  const session = browserSession(server, fetch, tokens);
  await session.resume();
  return {
    origin: server,
    accessToken: () => session.access(),
    account: entry,
  };
}

export function createApi(
  origin: URL,
  accessToken: () => Promise<string>,
  profileId: string | null = null,
): Api {
  return {
    asProfile: (id) => createApi(origin, accessToken, id),
    async json(path, init = {}) {
      const url = new URL(path, origin);
      if (url.origin !== origin.origin) {
        throw new Error("Unexpected API origin");
      }
      let response: Response;
      let waited = 0;
      for (let attempt = 0; ; attempt += 1) {
        response = await fetch(url, {
          method: init.method ?? (init.body === undefined ? "GET" : "POST"),
          redirect: "error",
          headers: {
            authorization: `Bearer ${await accessToken()}`,
            ...(profileId === null ? {} : { "x-streamist-profile": profileId }),
            ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        });
        // The server refused before doing anything: rate limited, or being updated.
        const retry = retryAfter(response.status, response.headers.get("retry-after"), {
          attempt,
          waited,
        });
        if (!retry) {
          break;
        }
        waited += retry.seconds;
        process.stderr.write(
          retry.reason === "unavailable"
            ? `The server is being updated; waiting ${String(retry.seconds)} s before retrying.\n`
            : `Too many requests; waiting ${String(retry.seconds)} s before retrying.\n`,
        );
        await sleep(retry.seconds * 1_000);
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
            "cache-control": MEDIA_CACHE_CONTROL,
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

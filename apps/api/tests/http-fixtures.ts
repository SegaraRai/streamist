import type { Env } from "../src/env.ts";
import { app } from "../src/index.ts";

/**
 * A request of a browser that is signed in to the account of `library`, which is the library or
 * what stands in for it. Tests mock `cloudflare:workers` and `cloudflare:workflows` first.
 */
export async function browserRequest(
  account: {
    userId: string;
    library: unknown;
    /** Takes the values that the accounts database is asked with. */
    bound?: unknown[];
    /** Takes the work that runs after the response, which is skipped without it. */
    background?: Promise<unknown>[];
  },
  method: string,
  path: string,
  {
    body,
    contentType = "application/json",
    profile,
  }: {
    body?: string;
    contentType?: string | null;
    /** The ID of the profile to act as, for another than the owner. */
    profile?: string;
  } = {},
) {
  const now = Date.now();
  const row = {
    id: account.userId,
    username: "owner",
    display_name: "Owner",
    locale: "en",
    created_at: now,
    updated_at: now,
    durable_object_name: "library",
    is_owner: 1,
    session_id: "session",
    last_seen_at: now,
  };
  const statement = {
    bind: (...values: unknown[]) => {
      account.bound?.push(...values);
      return statement;
    },
    first: async () => row,
    all: async () => ({
      results: [row],
    }),
    run: async () => ({}),
  };
  const bindings = {
    APP_ORIGIN: "https://streamist.example",
    ACCOUNTS: {
      batch: async () => [],
      prepare: () => statement,
    },
    LIBRARIES: {
      getByName: () => account.library,
    },
  } as unknown as Env;
  const response = await app.request(
    `https://streamist.example/api${path}`,
    {
      method,
      headers: {
        cookie: "streamist_session=token",
        origin: "https://streamist.example",
        ...(contentType === null ? {} : { "content-type": contentType }),
        ...(profile === undefined ? {} : { "x-streamist-profile": profile }),
      },
      // Bytes, for which `Request` adds no content type of its own.
      ...(body === undefined ? {} : { body: new TextEncoder().encode(body) }),
    },
    bindings,
    account.background && {
      waitUntil: (work) => void account.background?.push(work),
      passThroughOnException() {},
      props: {},
    },
  );
  return {
    status: response.status,
    body: response.status === 204 ? {} : await response.json<{ data?: unknown }>(),
  };
}

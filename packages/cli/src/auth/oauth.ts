import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { hostname } from "node:os";

import { signInResultPath, type SignInResult } from "@streamist/core/api";
import { TOKEN_SCOPES } from "@streamist/core/scopes";
import { z } from "zod";

import { askForCode, browserIsElsewhere, offerLink } from "./browser.ts";

/** Buffer subtracted from access token expiry so requests do not race token expiration. */
const EXPIRY_MARGIN_MS = 30_000;

const clientId = "streamist-cli";

const pairSchema = z.object({
  access_token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  refresh_token: z.string().regex(/^[A-Za-z0-9_-]{64}$/u),
  expires_in: z.int().positive(),
});

type Pair = z.infer<typeof pairSchema> & { expiresAt: number };

export interface StoredAccess {
  token: string;
  expiresAt: number;
}

/**
 * Token store for a saved account, shared across CLI processes.
 *
 * Because the server rotates refresh tokens and revokes the session if a refresh token is reused,
 * refresh tokens must only be read and replaced inside `exclusive`.
 */
export interface TokenStore {
  exclusive<T>(task: () => Promise<T>): Promise<T>;
  refreshToken(): Promise<string | undefined>;
  access(): Promise<StoredAccess | undefined>;
  save(refreshToken: string, access: StoredAccess): Promise<void>;
}

/** The server refused the code or refresh token, so asking again with it cannot succeed. */
class RefusedError extends Error {}

const fresh = (expiresAt: number) => Date.now() < expiresAt - EXPIRY_MARGIN_MS;

export function browserSession(origin: URL, transport: typeof fetch, store?: TokenStore) {
  let pair: Pair | undefined;
  let pending: Promise<string> | undefined;
  let browserRefreshing: Promise<Pair> | undefined;
  let refreshing: Promise<StoredAccess> | undefined;

  async function exchange(fields: Record<string, string>) {
    const response = await transport(new URL("/oauth/token", origin), {
      method: "POST",
      redirect: "error",
      // Keep well below the lock's stale timeout so a refresh cannot outlive its lock.
      signal: AbortSignal.timeout(20_000),
      body: new URLSearchParams({
        client_id: clientId,
        ...fields,
      }),
    });
    if (response.status >= 500 || response.status === 429) {
      // Transient server error or rate limit; preserve the stored session.
      throw new Error(`The server could not answer: HTTP ${String(response.status)}. Try again.`);
    }
    if (!response.ok) {
      throw new RefusedError("Authorization failed. Sign in again.");
    }
    const parsed = pairSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("Invalid OAuth response");
    }
    return {
      ...parsed.data,
      expiresAt: Date.now() + parsed.data.expires_in * 1000,
    };
  }

  const isPending = () => pending !== undefined;

  function authorizationLink(redirect: string, state: string, verifier: string) {
    const link = new URL("/oauth/authorize", origin);
    link.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: "code",
      state,
      // The account holder picks on the consent page which of these to grant.
      scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
      // Default device label shown on the OAuth consent page.
      device_name: hostname().replace(/\.local$/u, ""),
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();
    return link.href;
  }

  async function start() {
    const state = randomBytes(32).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    let consumed = false;
    const listener = createServer((request, response) => {
      const callback = URL.parse(request.url ?? "/", "http://127.0.0.1");
      if (
        consumed ||
        request.method !== "GET" ||
        !callback ||
        request.headers.host !== new URL(redirect).host ||
        callback.pathname !== "/oauth/callback" ||
        callback.searchParams.get("state") !== state
      ) {
        response.writeHead(400).end("Invalid callback");
        return;
      }
      consumed = true;
      clearTimeout(timeout);
      listener.close();
      response.setHeader("cache-control", "no-store");
      response.setHeader("referrer-policy", "no-referrer");
      const code = callback.searchParams.get("code");
      const finish = (result: SignInResult) => {
        response
          .writeHead(303, {
            location: new URL(signInResultPath(result), origin).href,
          })
          .end();
        pending = undefined;
      };
      if (!code) {
        finish(callback.searchParams.get("error") === "access_denied" ? "declined" : "failed");
        return;
      }
      void exchange({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        redirect_uri: redirect,
      }).then(
        (tokens) => {
          pair = tokens;
          finish("connected");
        },
        () => {
          finish("failed");
        },
      );
    });
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
    listener.unref();
    const address = listener.address();
    if (!address || typeof address === "string") {
      throw new Error("Missing loopback port");
    }
    const redirect = "http://127.0.0.1:" + address.port + "/oauth/callback";
    const timeout = setTimeout(() => {
      consumed = true;
      listener.close();
      pending = undefined;
    }, 10 * 60_000);
    timeout.unref();
    return authorizationLink(redirect, state, verifier);
  }

  /** Returns the cached access token if still valid, or refreshes using the latest stored refresh token. */
  function renew(saved: TokenStore) {
    return saved.exclusive(async (): Promise<StoredAccess> => {
      const cached = await saved.access();
      if (cached && fresh(cached.expiresAt)) {
        return cached;
      }
      const refreshToken = await saved.refreshToken();
      if (!refreshToken) {
        throw new Error("Signed out. Sign in again.");
      }
      const tokens = await exchange({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
      const access = {
        token: tokens.access_token,
        expiresAt: tokens.expiresAt,
      };
      await saved.save(tokens.refresh_token, access);
      return access;
    });
  }

  let stored: StoredAccess | undefined;
  return {
    /** Resumes a stored session, refreshing tokens only if no other process already did. */
    async resume() {
      if (!store) {
        throw new Error("Nothing to resume without a token store.");
      }
      stored = await renew(store);
    },
    async authorize(offer: (url: string, signal: AbortSignal) => void = offerLink) {
      const { authorizationUrl } = await this.login();
      const ended = new AbortController();
      if (authorizationUrl) {
        offer(authorizationUrl, ended.signal);
      }
      while (isPending()) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      ended.abort();
      if (!pair) {
        throw new Error("Authorization declined, expired or failed.");
      }
      return pair;
    },
    /** Signs in using an authorization code copied from the server's code page. */
    async authorizeWithCode(ask: (url: string) => Promise<string> = askForCode) {
      const redirect = new URL("/oauth/code", origin).href;
      const verifier = randomBytes(32).toString("base64url");
      const url = authorizationLink(redirect, randomBytes(32).toString("base64url"), verifier);
      pair = await exchange({
        grant_type: "authorization_code",
        code: await ask(url),
        code_verifier: verifier,
        redirect_uri: redirect,
      });
      return pair;
    },
    /** Signs in via local browser callback or manual code entry; `code` forces code entry. */
    signIn({ code = browserIsElsewhere() }: { code?: boolean | undefined } = {}) {
      return code ? this.authorizeWithCode() : this.authorize();
    },
    async login() {
      if (pair) {
        return {
          connected: true,
        };
      }
      pending ??= start().catch((error: unknown) => {
        pending = undefined;
        throw error;
      });
      return {
        connected: false,
        authorizationUrl: await pending,
      };
    },
    async access() {
      if (store && stored) {
        if (!fresh(stored.expiresAt)) {
          // After a failure, the next call tries again with what the store holds by then.
          refreshing ??= renew(store)
            .then((access) => {
              stored = access;
              return access;
            })
            .finally(() => {
              refreshing = undefined;
            });
          return (await refreshing).token;
        }
        return stored.token;
      }
      if (!pair) {
        throw new Error("Call login and authorize in the local browser first.");
      }
      if (!fresh(pair.expiresAt)) {
        browserRefreshing ??= exchange({
          grant_type: "refresh_token",
          refresh_token: pair.refresh_token,
        })
          .then(
            (tokens) => {
              pair = tokens;
              return tokens;
            },
            (error: unknown) => {
              if (!(error instanceof RefusedError)) {
                throw error;
              }
              pair = undefined;
              throw new Error("Session expired. Call login again.");
            },
          )
          .finally(() => {
            browserRefreshing = undefined;
          });
        return (await browserRefreshing).access_token;
      }
      return pair.access_token;
    },
  };
}

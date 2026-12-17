import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { TOKEN_SCOPES } from "@streamist/core";
import { z } from "zod";

const clientId = "streamist-cli";

const pairSchema = z.object({
  access_token: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  refresh_token: z.string().regex(/^[A-Za-z0-9_-]{64}$/u),
  expires_in: z.int().positive(),
});

type Pair = z.infer<typeof pairSchema> & { expiresAt: number };

export function browserSession(
  origin: URL,
  transport: typeof fetch,
  save?: (value: string) => Promise<void>,
) {
  let pair: Pair | undefined;
  let pending: Promise<string> | undefined;
  let refreshing: Promise<Pair> | undefined;
  async function exchange(fields: Record<string, string>) {
    const response = await transport(new URL("/oauth/token", origin), {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        client_id: clientId,
        ...fields,
      }),
    });
    if (!response.ok) {
      throw new Error("Authorization failed. Sign in again.");
    }
    const parsed = pairSchema.safeParse(await response.json());
    if (!parsed.success) {
      throw new Error("Invalid OAuth response");
    }
    await save?.(parsed.data.refresh_token);
    return {
      ...parsed.data,
      expiresAt: Date.now() + parsed.data.expires_in * 1000,
    };
  }
  const isPending = () => pending !== undefined;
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
      if (!code) {
        pending = undefined;
        response.writeHead(403).end("Authorization declined");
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
          pending = undefined;
          response.end("Connected to Streamist CLI. You can close this tab.");
        },
        () => {
          pending = undefined;
          response.writeHead(502).end("Authorization failed. Try again.");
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
    const link = new URL("/oauth/authorize", origin);
    link.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirect,
      response_type: "code",
      state,
      // The account holder picks on the consent page which of these to grant.
      scope: [...TOKEN_SCOPES, "offline_access"].join(" "),
      code_challenge_method: "S256",
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    }).toString();
    return link.href;
  }
  return {
    async resume(refreshToken: string) {
      pair = await exchange({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });
    },
    async authorize() {
      const state = await this.login();
      if (!state.connected) {
        console.error("Open this link in your browser to sign in:\n" + state.authorizationUrl);
      }
      while (isPending()) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (!pair) {
        throw new Error("Authorization declined, expired or failed.");
      }
      return pair;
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
      if (!pair) {
        throw new Error("Call login and authorize in the local browser first.");
      }
      if (Date.now() >= pair.expiresAt - 30_000) {
        refreshing ??= exchange({
          grant_type: "refresh_token",
          refresh_token: pair.refresh_token,
        })
          .then(
            (tokens) => {
              pair = tokens;
              return tokens;
            },
            () => {
              pair = undefined;
              throw new Error("Session expired. Call login again.");
            },
          )
          .finally(() => {
            refreshing = undefined;
          });
        return (await refreshing).access_token;
      }
      return pair.access_token;
    },
  };
}

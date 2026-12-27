import { describe, expect, it } from "vite-plus/test";

import {
  cacheSeconds,
  fetchClientMetadata,
  isMetadataClientId,
  loopbackOnly,
  parseClientMetadata,
  redirectAllowed,
} from "./client-metadata.ts";

const origin = "https://music.example";
const clientId = "https://agent.example/oauth/client.json";
const document = {
  client_id: clientId,
  client_name: "Example Agent",
  redirect_uris: ["https://agent.example/callback", "http://127.0.0.1:3000/callback"],
};

describe("metadata client IDs", () => {
  it("accepts normalized HTTPS URLs with a path on public hosts", () => {
    expect(isMetadataClientId(clientId, origin)).toBe(true);
    expect(isMetadataClientId("https://agent.example:8443/client", origin)).toBe(true);
  });

  it("rejects URLs forbidden by the draft or resolving to private addresses", () => {
    for (const value of [
      "http://agent.example/client",
      "https://agent.example/",
      "https://agent.example",
      "https://user@agent.example/client",
      "https://agent.example/client#fragment",
      "https://agent.example/client?query",
      "https://agent.example/a/../client",
      "https://agent.example:443/client",
      "https://Agent.example/client",
      "https://127.0.0.1/client",
      "https://[::1]/client",
      "https://localhost/client",
      "https://printer.local/client",
      "https://app.localhost/client",
      "https://intranet/client",
      "https://music.example/client.json",
      "streamist-cli",
      null,
    ]) {
      expect(isMetadataClientId(value, origin), String(value)).toBe(false);
    }
  });
});

describe("metadata documents", () => {
  it("retains the claimed client name and valid redirect URIs", () => {
    expect(
      parseClientMetadata(clientId, {
        ...document,
        client_name: " Example‮ Agent\u0000 ",
        redirect_uris: [...document.redirect_uris, "myapp:/callback", "http://agent.example/cb"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    ).toEqual({
      ok: true,
      metadata: {
        clientId,
        clientName: "Example Agent",
        redirectUris: document.redirect_uris,
      },
    });
    expect(parseClientMetadata(clientId, { ...document, client_name: 3 })).toMatchObject({
      ok: true,
      metadata: { clientName: null },
    });
  });

  it("accepts a client supporting none auth even if it prefers another method", () => {
    // Matches ChatGPT's client metadata document format.
    expect(
      parseClientMetadata(clientId, {
        ...document,
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
        token_endpoint_auth_signing_alg: "RS256",
        jwks_uri: "https://agent.example/jwks.json",
      }),
    ).toMatchObject({
      ok: true,
      metadata: {
        redirectUris: document.redirect_uris,
      },
    });
  });

  it("rejects documents with a mismatched URL, client secrets, or unsupported capabilities", () => {
    for (const fields of [
      { client_id: "https://other.example/client.json" },
      { client_secret: "shh" },
      { token_endpoint_auth_method: "client_secret_basic" },
      { token_endpoint_auth_method: "private_key_jwt" },
      { token_endpoint_auth_methods_supported: ["private_key_jwt"] },
      { jwks: { keys: [] }, jwks_uri: "https://agent.example/jwks" },
      { grant_types: ["client_credentials"] },
      { response_types: ["token"] },
      { redirect_uris: ["myapp:/callback"] },
      { redirect_uris: "https://agent.example/callback" },
    ]) {
      expect(
        parseClientMetadata(clientId, { ...document, ...fields }),
        JSON.stringify(fields),
      ).toMatchObject({ ok: false, transient: false });
    }
    expect(parseClientMetadata(clientId, [document])).toMatchObject({ ok: false });
  });

  it("matches redirect URIs exactly except for ephemeral loopback ports", () => {
    const { metadata } = parseClientMetadata(clientId, document) as {
      metadata: Parameters<typeof redirectAllowed>[0];
    };
    expect(redirectAllowed(metadata, "https://agent.example/callback")).toBe(true);
    expect(redirectAllowed(metadata, "https://agent.example/callback/")).toBe(false);
    expect(redirectAllowed(metadata, "https://agent.example:8443/callback")).toBe(false);
    expect(redirectAllowed(metadata, "http://127.0.0.1:49152/callback")).toBe(true);
    expect(redirectAllowed(metadata, "http://127.0.0.1/callback")).toBe(true);
    expect(redirectAllowed(metadata, "http://127.0.0.1:49152/other")).toBe(false);
    expect(redirectAllowed(metadata, "http://[::1]:49152/callback")).toBe(false);
    expect(loopbackOnly(metadata)).toBe(false);
    expect(
      loopbackOnly({ ...metadata, redirectUris: ["http://localhost:1/cb", "http://[::1]/cb"] }),
    ).toBe(true);
  });

  it("caches documents according to Cache-Control within configured bounds", () => {
    expect(cacheSeconds(null)).toBe(3_600);
    expect(cacheSeconds("public, max-age=600")).toBe(600);
    expect(cacheSeconds("max-age=5")).toBe(300);
    expect(cacheSeconds("max-age=31536000")).toBe(86_400);
    expect(cacheSeconds("no-store")).toBe(300);
  });
});

describe("fetching documents", () => {
  const respond =
    (response: () => Response, calls: RequestInit[] = []): typeof fetch =>
    async (_url, init) => {
      calls.push(init ?? {});
      return response();
    };

  it("requests JSON without following redirects", async () => {
    const calls: RequestInit[] = [];
    const result = await fetchClientMetadata(
      clientId,
      respond(
        () =>
          Response.json(document, {
            headers: { "cache-control": "max-age=900" },
          }),
        calls,
      ),
    );
    expect(result).toMatchObject({ ok: true, maxAgeSeconds: 900 });
    expect(calls[0]).toMatchObject({ redirect: "manual", headers: { accept: "application/json" } });
  });

  it("distinguishes transient fetch failures from invalid metadata documents", async () => {
    const outcome = async (response: () => Response) =>
      fetchClientMetadata(clientId, respond(response));
    expect(await outcome(() => new Response(null, { status: 302 }))).toMatchObject({
      ok: false,
      transient: false,
    });
    expect(await outcome(() => new Response(null, { status: 404 }))).toMatchObject({
      transient: false,
    });
    expect(await outcome(() => new Response(null, { status: 503 }))).toMatchObject({
      transient: true,
    });
    expect(await outcome(() => new Response("not json"))).toMatchObject({ transient: false });
    expect(
      await outcome(() => new Response(JSON.stringify({ ...document, pad: "x".repeat(6_000) }))),
    ).toMatchObject({ ok: false, problem: "metadata_too_large" });
    expect(
      await fetchClientMetadata(clientId, async () => {
        throw new TypeError("network");
      }),
    ).toMatchObject({ ok: false, transient: true });
  });
});

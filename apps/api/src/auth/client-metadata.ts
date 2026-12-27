// Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document): an unregistered MCP
// client identifies itself by an HTTPS URL serving a JSON document with its name and redirect URIs.
// Streamist fetches and caches the required fields, then handles the client like its built-in MCP client.

import { authorizationMaySucceedLater, type AuthorizationProblem } from "@streamist/core/api";

import findClientMetadata from "../accounts-db/auth/find-client-metadata.sql";
import forgetClientMetadata from "../accounts-db/auth/forget-client-metadata.sql";
import storeClientMetadata from "../accounts-db/auth/store-client-metadata.sql";
import type { Env } from "../env.ts";

/** Maximum metadata document size Streamist will read, per the draft recommendation. */
export const METADATA_MAX_BYTES = 5 * 1024;

const FETCH_TIMEOUT_MILLIS = 5_000;
const MIN_CACHE_SECONDS = 5 * 60;
const DEFAULT_CACHE_SECONDS = 60 * 60;
const MAX_CACHE_SECONDS = 24 * 60 * 60;
const MAX_CLIENT_NAME_LENGTH = 100;
/** Retention period for an expired document so existing grants can still display its client name. */
const KEEP_EXPIRED_MILLIS = 30 * 24 * 60 * 60 * 1_000;

export interface ClientMetadata {
  clientId: string;
  /** Client name claimed by the document; UI screens display the client ID host alongside it. */
  clientName: string | null;
  redirectUris: string[];
}

export type MetadataResult =
  | {
      ok: true;
      metadata: ClientMetadata;
    }
  | MetadataFailure;

export interface MetadataFailure {
  ok: false;
  problem: AuthorizationProblem;
  /** Non-200 HTTP status returned when fetching the document. */
  status?: number;
  transient: boolean;
}

/** Builds a rejection result using the error code displayed on the error page and in logs. */
export function clientFailure(problem: AuthorizationProblem, status?: number): MetadataFailure {
  const reason = status === undefined ? { problem } : { problem, status };
  return {
    ok: false,
    ...reason,
    transient: authorizationMaySucceedLater(reason),
  };
}

const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Returns whether a client ID is a fetchable metadata document URL: a normalized HTTPS URL with a
 * non-root path on a public hostname different from this instance's host. IP addresses and local
 * hostnames are rejected because the server fetches the document directly.
 */
export function isMetadataClientId(value: string | null | undefined, appOrigin: string): boolean {
  if (!value?.startsWith("https://") || value.length > 2_048 || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  return (
    // Normalizing would change dot segments, an explicit default port or a stray character,
    // and the draft compares client IDs as plain strings.
    url.href === value &&
    url.username === "" &&
    url.password === "" &&
    url.search === "" &&
    !value.includes("#") &&
    url.pathname !== "/" &&
    host.includes(".") &&
    !host.startsWith("[") &&
    !/^[\d.]+$/u.test(host) &&
    !host.endsWith(".localhost") &&
    !host.endsWith(".local") &&
    !host.endsWith(".internal") &&
    host !== new URL(appOrigin).hostname.toLowerCase()
  );
}

/** Returns the host of a metadata client ID, shown in the UI as the client's verified identity. */
export function metadataClientHost(clientId: string): string {
  return new URL(clientId).host;
}

function loopback(url: URL): boolean {
  return url.protocol === "http:" && loopbackHosts.has(url.hostname);
}

/** A registered redirect URI Streamist accepts: HTTPS, or HTTP on a loopback address. */
function usableRedirectUri(value: unknown): value is string {
  if (typeof value !== "string" || value.includes("#") || !URL.canParse(value)) {
    return false;
  }
  const url = new URL(value);
  return (
    url.href === value &&
    url.username === "" &&
    url.password === "" &&
    (url.protocol === "https:" || loopback(url))
  );
}

/** Returns an authorization problem if the document requires capabilities Streamist does not support. */
function unsupported(document: Record<string, unknown>): AuthorizationProblem | null {
  const includes = (name: string, value: string) => {
    const field = document[name];
    return field === undefined || (Array.isArray(field) && field.includes(value));
  };
  if ("client_secret" in document || "client_secret_expires_at" in document) {
    return "metadata_secret";
  }
  if ("jwks" in document && "jwks_uri" in document) {
    return "metadata_keys";
  }
  // Streamist only supports public clients (unauthenticated token endpoint). A client listing
  // supported methods may prefer another method (as ChatGPT does) and fall back to `none` per
  // Streamist's authorization server metadata.
  const method = document.token_endpoint_auth_method;
  const publicClient =
    document.token_endpoint_auth_methods_supported === undefined
      ? method === undefined || method === "none"
      : includes("token_endpoint_auth_methods_supported", "none");
  if (!publicClient) {
    return "metadata_auth_method";
  }
  if (!includes("grant_types", "authorization_code")) {
    return "metadata_grant_type";
  }
  if (!includes("response_types", "code")) {
    return "metadata_response_type";
  }
  return null;
}

/** Validates a fetched document against the client ID it was fetched from. */
export function parseClientMetadata(clientId: string, document: unknown): MetadataResult {
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return clientFailure("metadata_not_json");
  }
  const fields = document as Record<string, unknown>;
  if (fields.client_id !== clientId) {
    return clientFailure("metadata_client_id");
  }
  const problem = unsupported(fields);
  if (problem) {
    return clientFailure(problem);
  }
  const redirectUris = Array.isArray(fields.redirect_uris)
    ? [...new Set(fields.redirect_uris.filter(usableRedirectUri))]
    : [];
  if (redirectUris.length === 0) {
    return clientFailure("metadata_redirect_uris");
  }
  // Control and formatting characters could make a claimed name look like another.
  const name =
    typeof fields.client_name === "string"
      ? fields.client_name.replaceAll(/[\p{Cc}\p{Cf}]/gu, "").trim()
      : "";
  return {
    ok: true,
    metadata: {
      clientId,
      clientName: name ? name.slice(0, MAX_CLIENT_NAME_LENGTH) : null,
      redirectUris,
    },
  };
}

/**
 * Returns whether an authorization request may redirect to `value`: either an exact string match
 * against a registered redirect URI, or a loopback URI differing only by port (for native apps).
 */
export function redirectAllowed(metadata: ClientMetadata, value: string): boolean {
  if (metadata.redirectUris.includes(value)) {
    return true;
  }
  if (!usableRedirectUri(value)) {
    return false;
  }
  const requested = new URL(value);
  if (!loopback(requested)) {
    return false;
  }
  requested.port = "";
  return metadata.redirectUris.some((registered) => {
    const url = new URL(registered);
    if (!loopback(url)) {
      return false;
    }
    url.port = "";
    return url.href === requested.href;
  });
}

/** Returns whether all registered redirect URIs for the client point to loopback addresses. */
export function loopbackOnly(metadata: ClientMetadata): boolean {
  return metadata.redirectUris.every((uri) => loopback(new URL(uri)));
}

/** Computes cache TTL in seconds from a Cache-Control header, clamped to configured bounds. */
export function cacheSeconds(cacheControl: string | null): number {
  const directives = (cacheControl ?? "").toLowerCase();
  if (/(?:^|,)\s*(?:no-store|no-cache)\b/u.test(directives)) {
    return MIN_CACHE_SECONDS;
  }
  const maxAge = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/u.exec(directives)?.[1];
  if (maxAge === undefined) {
    return DEFAULT_CACHE_SECONDS;
  }
  return Math.min(MAX_CACHE_SECONDS, Math.max(MIN_CACHE_SECONDS, Number(maxAge)));
}

async function readLimited(response: Response): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > METADATA_MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Fetches and validates a metadata document without following redirects or sending credentials.
 * Network failures, timeouts, and 5xx responses are transient, allowing a previously cached
 * document to remain usable.
 */
export async function fetchClientMetadata(
  clientId: string,
  fetcher: typeof fetch = fetch,
): Promise<MetadataResult & { maxAgeSeconds?: number }> {
  let response: Response;
  try {
    response = await fetcher(clientId, {
      method: "GET",
      redirect: "manual",
      headers: {
        accept: "application/json",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MILLIS),
    });
  } catch {
    return clientFailure("metadata_unreachable");
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return clientFailure("metadata_status", response.status);
  }
  let text: string | null;
  try {
    text = await readLimited(response);
  } catch {
    return clientFailure("metadata_unreachable");
  }
  if (text === null) {
    return clientFailure("metadata_too_large");
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return clientFailure("metadata_not_json");
  }
  const result = parseClientMetadata(clientId, document);
  return result.ok
    ? { ...result, maxAgeSeconds: cacheSeconds(response.headers.get("cache-control")) }
    : result;
}

export function unusedClientMetadataCutoff(now: number): number {
  return now - KEEP_EXPIRED_MILLIS;
}

interface StoredMetadataRow {
  client_id: string;
  client_name: string | null;
  redirect_uris: string;
  expires_at: number;
}

function storedMetadata(row: StoredMetadataRow): ClientMetadata {
  return {
    clientId: row.client_id,
    clientName: row.client_name,
    redirectUris: JSON.parse(row.redirect_uris) as string[],
  };
}

/**
 * Resolves metadata for a client ID: returns the cached document if fresh, otherwise fetches a new
 * one and falls back to the cached copy on transient fetch failures.
 */
export async function resolveClientMetadata(
  env: Env,
  clientId: string,
  fetcher: typeof fetch = fetch,
): Promise<MetadataResult> {
  const now = Date.now();
  const kept = await findClientMetadata.run(env.ACCOUNTS, {
    clientId,
  });
  if (kept && kept.expires_at > now) {
    return {
      ok: true,
      metadata: storedMetadata(kept),
    };
  }
  const fetched = await fetchClientMetadata(clientId, fetcher);
  if (fetched.ok) {
    const { metadata } = fetched;
    await storeClientMetadata.run(env.ACCOUNTS, {
      clientId,
      clientName: metadata.clientName,
      redirectUris: JSON.stringify(metadata.redirectUris),
      expiresAt: now + (fetched.maxAgeSeconds ?? DEFAULT_CACHE_SECONDS) * 1_000,
    });
    return {
      ok: true,
      metadata,
    };
  }
  if (fetched.transient && kept) {
    return {
      ok: true,
      metadata: storedMetadata(kept),
    };
  }
  if (!fetched.transient && kept) {
    await forgetClientMetadata.run(env.ACCOUNTS, {
      clientId,
    });
  }
  return fetched;
}

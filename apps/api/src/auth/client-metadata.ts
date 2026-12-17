// Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document): an MCP client
// that has no client ID here names itself by an HTTPS URL, and that URL serves a JSON document
// with its name and redirect URIs. Streamist fetches the document, keeps what it needs, and
// treats the client like its own MCP client otherwise.

import type { Env } from "../env.ts";

/** The most of a document Streamist reads, as the draft recommends. */
export const METADATA_MAX_BYTES = 5 * 1024;
const FETCH_TIMEOUT_MILLIS = 5_000;
const MIN_CACHE_SECONDS = 5 * 60;
const DEFAULT_CACHE_SECONDS = 60 * 60;
const MAX_CACHE_SECONDS = 24 * 60 * 60;
const MAX_CLIENT_NAME_LENGTH = 100;
/** How long a document stays after it expires, for the name of a grant that still uses it. */
const KEEP_EXPIRED_MILLIS = 30 * 24 * 60 * 60 * 1_000;

export interface ClientMetadata {
  clientId: string;
  /** The name the document claims; screens show the client ID's host beside it. */
  clientName: string | null;
  redirectUris: string[];
}

export type MetadataResult =
  | { ok: true; metadata: ClientMetadata }
  | { ok: false; error: string; transient: boolean };

const loopbackHosts = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * Whether a client ID names a metadata document Streamist may fetch: an HTTPS URL with a path,
 * written as its own normalized form, on a public host name other than this instance's.
 * IP addresses and local names are refused, since the document is fetched from the server.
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

/** The host a metadata client ID names, which screens show as the client's identity. */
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

/** Whether a document's declarations exclude the one way Streamist serves clients. */
function unsupported(document: Record<string, unknown>): string | null {
  const includes = (name: string, value: string) => {
    const field = document[name];
    return field === undefined || (Array.isArray(field) && field.includes(value));
  };
  if ("client_secret" in document || "client_secret_expires_at" in document) {
    return "The document must not contain a client secret";
  }
  if ("jwks" in document && "jwks_uri" in document) {
    return "The document must not contain both jwks and jwks_uri";
  }
  // Streamist's clients are public: the token endpoint authenticates none of them.
  const method = document.token_endpoint_auth_method;
  if (
    (method !== undefined && method !== "none") ||
    !includes("token_endpoint_auth_methods_supported", "none")
  ) {
    return "The client must use the token endpoint authentication method none";
  }
  if (!includes("grant_types", "authorization_code")) {
    return "The client must use the authorization code grant";
  }
  if (!includes("response_types", "code")) {
    return "The client must use the code response type";
  }
  return null;
}

/** Validates a fetched document against the client ID it was fetched from. */
export function parseClientMetadata(clientId: string, document: unknown): MetadataResult {
  const refuse = (error: string): MetadataResult => ({ ok: false, error, transient: false });
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return refuse("The document is not a JSON object");
  }
  const fields = document as Record<string, unknown>;
  if (fields.client_id !== clientId) {
    return refuse("The document's client_id does not match its URL");
  }
  const problem = unsupported(fields);
  if (problem) {
    return refuse(problem);
  }
  const redirectUris = Array.isArray(fields.redirect_uris)
    ? [...new Set(fields.redirect_uris.filter(usableRedirectUri))]
    : [];
  if (redirectUris.length === 0) {
    return refuse("The document registers no HTTPS or loopback redirect URI");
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
 * Whether an authorization request may send its code to a redirect URI: one the document
 * registers, string for string, or a loopback one on another port, which native apps choose
 * when they start.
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

/** Whether the redirect URIs a client may use all stay on the computer it runs on. */
export function loopbackOnly(metadata: ClientMetadata): boolean {
  return metadata.redirectUris.every((uri) => loopback(new URL(uri)));
}

/** How long a fetched document is kept, from its Cache-Control header within fixed bounds. */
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
 * Fetches and validates a document. Redirects are not followed, and no cookie or credential is
 * sent. Network failures, timeouts and server errors are transient: a document kept from an
 * earlier fetch still serves while they last.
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
    return {
      ok: false,
      error: "The document could not be fetched",
      transient: true,
    };
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    return {
      ok: false,
      error: `The document answered HTTP ${String(response.status)}`,
      transient: response.status === 429 || response.status >= 500,
    };
  }
  let text: string | null;
  try {
    text = await readLimited(response);
  } catch {
    return {
      ok: false,
      error: "The document could not be read",
      transient: true,
    };
  }
  if (text === null) {
    return {
      ok: false,
      error: "The document is larger than 5 KB",
      transient: false,
    };
  }
  let document: unknown;
  try {
    document = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error: "The document is not JSON",
      transient: false,
    };
  }
  const result = parseClientMetadata(clientId, document);
  return result.ok
    ? { ...result, maxAgeSeconds: cacheSeconds(response.headers.get("cache-control")) }
    : result;
}

/** Reads a kept document. Binds the client ID. */
export const findClientMetadata = `SELECT client_id, client_name, redirect_uris, expires_at
  FROM oauth_client_metadata WHERE client_id = ?`;

/** Keeps a validated document. Binds the client ID, name, redirect URIs, and both times. */
export const storeClientMetadata = `INSERT INTO oauth_client_metadata
    (client_id, client_name, redirect_uris, fetched_at, expires_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(client_id) DO UPDATE SET
    client_name = excluded.client_name, redirect_uris = excluded.redirect_uris,
    fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`;

/** Drops a document that is no longer valid. Binds the client ID. */
export const forgetClientMetadata = `DELETE FROM oauth_client_metadata WHERE client_id = ?`;

/**
 * Drops documents long expired that no grant names anymore. Binds the time before which they
 * expired.
 */
export const forgetUnusedClientMetadata = `DELETE FROM oauth_client_metadata
  WHERE expires_at <= ?
    AND NOT EXISTS (SELECT 1 FROM oauth_grants g WHERE g.client_id = oauth_client_metadata.client_id)`;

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
 * The document of a metadata client ID: the kept one while it is fresh, otherwise a new fetch,
 * falling back to the kept one while fetching fails transiently.
 */
export async function resolveClientMetadata(
  env: Env,
  clientId: string,
  fetcher: typeof fetch = fetch,
): Promise<MetadataResult> {
  const now = Date.now();
  const kept = await env.ACCOUNTS.prepare(findClientMetadata)
    .bind(clientId)
    .first<StoredMetadataRow>();
  if (kept && kept.expires_at > now) {
    return {
      ok: true,
      metadata: storedMetadata(kept),
    };
  }
  const fetched = await fetchClientMetadata(clientId, fetcher);
  if (fetched.ok) {
    const { metadata } = fetched;
    await env.ACCOUNTS.prepare(storeClientMetadata)
      .bind(
        clientId,
        metadata.clientName,
        JSON.stringify(metadata.redirectUris),
        now,
        now + (fetched.maxAgeSeconds ?? DEFAULT_CACHE_SECONDS) * 1_000,
      )
      .run();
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
    await env.ACCOUNTS.prepare(forgetClientMetadata).bind(clientId).run();
  }
  return {
    ok: false,
    error: fetched.error,
    transient: fetched.transient,
  };
}

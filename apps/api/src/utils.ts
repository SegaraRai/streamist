import type { Context } from "hono";

const encoder = new TextEncoder();

export function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

export function randomToken(bytes = 32): string {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return base64Url(value);
}

export function uuidV7(now = Date.now()): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let timestamp = BigInt(now);
  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = Number(timestamp & 0xffn);
    timestamp >>= 8n;
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Computes the lowercase hex SHA-256 digest of `bytes`, matching the upload digest format. */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
  );
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}

/** Compares secrets in time independent of where they differ, by comparing their digests. */
export async function secretsMatch(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all(
    [left, right].map(
      async (value) => new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))),
    ),
  );
  let difference = 0;
  for (let index = 0; index < a!.length; index += 1) {
    difference |= a![index]! ^ b![index]!;
  }
  return difference === 0;
}

/**
 * Runs `work` after the response is sent. Requests made in-process, such as in tests, have no
 * execution context to run it in, and skip it.
 */
export function inBackground(
  context: Pick<Context, "executionCtx">,
  work: () => Promise<unknown>,
): void {
  let execution: Context["executionCtx"];
  try {
    execution = context.executionCtx;
  } catch {
    return;
  }
  execution.waitUntil(work());
}

/** Builds a JSON API error response; `code` identifies machine-readable errors such as `limit_exceeded`. */
export function jsonError(message: string, status: number, code?: string): Response {
  return Response.json(
    {
      error: code === undefined ? { message, status } : { message, status, code },
    },
    {
      status,
    },
  );
}

export function safeObjectKey(userId: string, key: string): boolean {
  if (key.includes("..") || key.startsWith("/") || key.includes("\\")) {
    return false;
  }
  return key.startsWith(`users/${userId}/`);
}

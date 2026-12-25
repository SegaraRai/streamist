import type { Env } from "../env.ts";
import { encodeRfc3986, presignS3Url } from "./sigv4.ts";

/** How long a signed address works when its caller does not say. */
const DEFAULT_URL_SECONDS = 15 * 60;

function requireR2Credentials(env: Env): {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
} {
  if (
    !env.R2_ACCOUNT_ID ||
    !env.R2_BUCKET_NAME ||
    !env.R2_ACCESS_KEY_ID ||
    !env.R2_SECRET_ACCESS_KEY
  ) {
    throw new Error("R2 S3 credentials are not configured");
  }
  return {
    accountId: env.R2_ACCOUNT_ID,
    bucket: env.R2_BUCKET_NAME,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  };
}

function objectUrl(accountId: string, bucket: string, key: string): URL {
  const encodedKey = key.split("/").map(encodeRfc3986).join("/");
  return new URL(`https://${accountId}.r2.cloudflarestorage.com/${bucket}/${encodedKey}`);
}

/** When an address signed now stops working, unless its caller said how long it works. */
export function signedUrlExpiry(): string {
  return new Date(Date.now() + DEFAULT_URL_SECONDS * 1_000).toISOString();
}

export async function signR2Object(
  env: Env,
  key: string,
  method: "GET" | "PUT",
  options: {
    uploadId?: string;
    partNumber?: number;
    expiresSeconds?: number;
  } = {},
): Promise<string> {
  return createR2Signer(env)(key, method, options);
}

export function createR2Signer(env: Env) {
  const credentials = requireR2Credentials(env);
  return async (
    key: string,
    method: "GET" | "PUT",
    options: {
      uploadId?: string;
      partNumber?: number;
      expiresSeconds?: number;
      responseContentDisposition?: string;
      responseContentType?: string;
      now?: Date;
    } = {},
  ): Promise<string> => {
    const url = objectUrl(credentials.accountId, credentials.bucket, key);
    if (options.uploadId) {
      url.searchParams.set("uploadId", options.uploadId);
    }
    if (options.partNumber) {
      url.searchParams.set("partNumber", String(options.partNumber));
    }
    if (options.responseContentDisposition) {
      url.searchParams.set("response-content-disposition", options.responseContentDisposition);
    }
    if (options.responseContentType) {
      url.searchParams.set("response-content-type", options.responseContentType);
    }
    return presignS3Url({
      method,
      url,
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      region: "auto",
      expiresSeconds: options.expiresSeconds ?? DEFAULT_URL_SECONDS,
      now: options.now,
    });
  };
}

/** RFC 6266 attachment header with an ASCII fallback and the UTF-8 name. */
export function attachmentDisposition(filename: string): string {
  const safe = filename.replace(/[\p{Cc}/\\]/gu, "_").trim() || "download";
  const ascii = safe.replace(/[^\x20-\x7e]/gu, "_").replace(/["%]/gu, "_");
  const encoded = encodeURIComponent(safe).replace(
    /['()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

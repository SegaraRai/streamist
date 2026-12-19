const encoder = new TextEncoder();

/** RFC 3986 percent-encoding as required by AWS Signature Version 4. */
export function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(value: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}

async function hmacSha256(key: BufferSource, value: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    {
      name: "HMAC",
      hash: "SHA-256",
    },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(value));
}

function formatAmzDate(date: Date): {
  amzDate: string;
  dateStamp: string;
} {
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/gu, "");
  return {
    amzDate,
    dateStamp: amzDate.slice(0, 8),
  };
}

/** Signs an S3-compatible object URL with AWS Signature Version 4 query parameters. */
export async function presignS3Url(options: {
  method: "GET" | "PUT";
  url: URL;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  expiresSeconds: number;
  now?: Date | undefined;
}): Promise<string> {
  const service = "s3";
  const { amzDate, dateStamp } = formatAmzDate(options.now ?? new Date());
  const credentialScope = `${dateStamp}/${options.region}/${service}/aws4_request`;

  const signedUrl = new URL(options.url.href);
  signedUrl.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
  signedUrl.searchParams.set("X-Amz-Credential", `${options.accessKeyId}/${credentialScope}`);
  signedUrl.searchParams.set("X-Amz-Date", amzDate);
  signedUrl.searchParams.set("X-Amz-Expires", String(options.expiresSeconds));
  signedUrl.searchParams.set("X-Amz-SignedHeaders", "host");

  const canonicalUri = signedUrl.pathname
    .split("/")
    .map((segment) => encodeRfc3986(decodeURIComponent(segment)))
    .join("/");

  const canonicalQuery = [...signedUrl.searchParams.entries()]
    .map(([key, value]): [string, string] => [encodeRfc3986(key), encodeRfc3986(value)])
    .toSorted(([aKey, aVal], [bKey, bVal]) =>
      aKey < bKey ? -1 : aKey > bKey ? 1 : aVal < bVal ? -1 : aVal > bVal ? 1 : 0,
    )
    .map(([key, value]) => `${key}=${value}`)
    .join("&");

  const canonicalRequest = [
    options.method,
    canonicalUri,
    canonicalQuery,
    `host:${signedUrl.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = await hmacSha256(encoder.encode(`AWS4${options.secretAccessKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, options.region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, "aws4_request");
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  signedUrl.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
  return signedUrl.href;
}

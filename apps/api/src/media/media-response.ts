import { attachmentDisposition } from "./storage.ts";

/**
 * Builds a hardened media response. Because media shares the app's origin, responses enforce
 * `nosniff` and a sandboxed CSP without scripts. Setting `attachment` serves an uploaded original
 * as a download rather than inline.
 */
export function mediaObjectResponse(
  /** The Range header the object was read with, if any. */
  range: string | null,
  object: R2ObjectBody,
  mediaType: string,
  cacheable: boolean,
  attachment?: {
    filename: string;
  },
): Response {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (mediaType) {
    headers.set("content-type", mediaType);
  }
  if (attachment) {
    headers.set("content-disposition", attachmentDisposition(attachment.filename));
  } else {
    headers.delete("content-disposition");
  }
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "sandbox; default-src 'none'");
  headers.set("etag", object.httpEtag);
  headers.set("accept-ranges", "bytes");
  headers.set("vary", "cookie, x-streamist-profile, sec-streamist-native");
  headers.set(
    "cache-control",
    cacheable ? "private, max-age=31536000, immutable" : "private, no-store",
  );

  if (range && object.range) {
    const returned = object.range as { offset: number; length: number };
    headers.set(
      "content-range",
      `bytes ${returned.offset}-${returned.offset + returned.length - 1}/${object.size}`,
    );
    headers.set("content-length", String(returned.length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("content-length", String(object.size));
  return new Response(object.body, { headers });
}

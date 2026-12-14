export function mediaObjectResponse(
  /** The Range header the object was read with, if any. */
  range: string | null,
  object: R2ObjectBody,
  mediaType: string,
  cacheable: boolean,
): Response {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (mediaType) {
    headers.set("content-type", mediaType);
  }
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

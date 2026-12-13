export function mediaObjectResponse(
  request: Request,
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

  if (request.headers.has("range") && object.range) {
    const range = object.range as { offset: number; length: number };
    headers.set(
      "content-range",
      `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`,
    );
    headers.set("content-length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("content-length", String(object.size));
  return new Response(object.body, { headers });
}

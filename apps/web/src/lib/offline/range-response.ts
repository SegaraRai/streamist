/**
 * Answers a media request from a whole saved file. Players seek with Range requests, and Safari
 * plays nothing without a partial response to them.
 */
export async function rangeResponse(range: string | null, saved: Response): Promise<Response> {
  const match = /^bytes=(\d*)-(\d*)$/u.exec(range?.trim() ?? "");
  // Anything but one plain range may be ignored, which answers with the whole file.
  if (!match || (!match[1] && !match[2])) {
    return saved;
  }
  const file = await saved.blob();
  const last = file.size - 1;
  const start = match[1] ? Number(match[1]) : Math.max(0, file.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), last) : last;
  const headers = new Headers(saved.headers);
  headers.set("accept-ranges", "bytes");
  if (start > end) {
    headers.delete("content-length");
    headers.set("content-range", `bytes */${String(file.size)}`);
    return new Response(null, { status: 416, statusText: "Range Not Satisfiable", headers });
  }
  headers.set("content-range", `bytes ${String(start)}-${String(end)}/${String(file.size)}`);
  headers.set("content-length", String(end - start + 1));
  return new Response(file.slice(start, end + 1), {
    status: 206,
    statusText: "Partial Content",
    headers,
  });
}

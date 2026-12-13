import type { LibraryDurableObject } from "./durable-object.ts";

export function upgradePlaybackSocket(lib: LibraryDurableObject, url: URL): Response {
  const pair = new WebSocketPair();
  const client = pair[0];
  const server = pair[1];
  const sessionId = url.searchParams.get("session") ?? crypto.randomUUID();
  server.serializeAttachment({ sessionId });
  lib.ctx.acceptWebSocket(server, [sessionId]);
  return new Response(null, { status: 101, webSocket: client });
}

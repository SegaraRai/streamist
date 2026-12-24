import { createApiTransport } from "@streamist/client/api-transport";
import { getBindings } from "fetchlet/runtime";

import type { HostBridge, HostEvent } from "./bridge.ts";
import { HostSession } from "./host-session.ts";

/** Names the API forwarder of the app, which answers for the account and profile of a path. */
const HOST_API_ORIGIN = "https://streamist.internal";

interface Events {
  socket(): {
    addEventListener(type: "message", listener: (event: { data: string }) => void): void;
    addEventListener(type: "close", listener: () => void): void;
  };
}

/**
 * Runs the player of the app until the host closes `events`. It is a single call that never
 * returns, so that its timers and its connection to the hub live as long as the app.
 */
export function run(events: Events): Promise<void> {
  const { HOST } = getBindings() as unknown as { HOST: HostBridge };
  const session = new HostSession(HOST, {
    api: ({ account, profile }) =>
      createApiTransport(
        {
          account,
          profile: profile === "owner" ? null : profile,
          prefix: `${HOST_API_ORIGIN}/a/${account}/p/${profile}`,
        },
        () => null,
      ),
  });
  const socket = events.socket();
  socket.addEventListener("message", ({ data }) => {
    session.receive(JSON.parse(data) as HostEvent);
  });
  return new Promise((resolve) => {
    socket.addEventListener("close", resolve);
  });
}

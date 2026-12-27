import { createApiTransport } from "@streamist/client/api-transport";
import { HostSession, type HostBridge, type HostEvent } from "@streamist/player/host";
import { getBindings } from "fetchlet/runtime";

/** Internal origin for the native host's API forwarder, routed by account and profile path. */
const HOST_API_ORIGIN = "https://streamist.internal";

interface Events {
  socket(): {
    addEventListener(type: "message", listener: (event: { data: string }) => void): void;
    addEventListener(type: "close", listener: () => void): void;
  };
}

/**
 * Runs the native host playback session until `events` closes. Intentionally stays pending for
 * the lifetime of the app so timers and hub connections remain alive.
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

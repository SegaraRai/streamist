import type { ApiTransport } from "@streamist/client/api-transport";
import { NativePlaybackBackend, type NativePlayerHost } from "@streamist/client/native-playback";
import {
  PLAY_BATCH,
  PlaybackQueueSchema,
  sharedQueueFromWire,
  type Play,
  type PlaybackQueueWire,
} from "@streamist/core/playback";

import { plainCell } from "../cell.ts";
import {
  PlaybackConnect,
  type PlaybackConnectHandlers,
  type PlaybackLink,
  type PlaybackWakeups,
} from "../connect.ts";
import type { PlayerCoreHost, PlayerEnvironment, SavedPlayerSnapshot } from "../environment.ts";
import { postPlays } from "../plays-api.ts";
import { prefetchCount } from "../prefetch.ts";
import type { HostBridge, HostEvent } from "./bridge.ts";
import { HostLibrary } from "./host-library.ts";
import { HostPlayer } from "./host-player.ts";
import { HostSettingsState } from "./host-settings.ts";
import type { HostMessage, HostNetwork, HostScope, OpenMessage, PageMessage } from "./protocol.ts";

/** Prefix for placeholder artwork IDs resolved to data URLs before native player calls. */
const READY_ARTWORK = "ready:";
const KEPT_ARTWORK = 16;

/** Max time (ms) a command waits for the host library cache to populate after sign-in. */
const LIBRARY_WAIT_MILLIS = 20_000;

export interface HostSessionOptions {
  /** Creates an `ApiTransport` for the given host scope. */
  api(scope: HostScope): ApiTransport;
  /** Optional custom `PlaybackLink` factory (defaults to `PlaybackConnect`). */
  connect?: (
    api: ApiTransport,
    handlers: PlaybackConnectHandlers,
    wakeups: PlaybackWakeups,
  ) => PlaybackLink;
}

/** Active playback session state for the currently open account and profile. */
interface Open {
  readonly scope: HostScope;
  readonly opening: OpenMessage;
  readonly player: HostPlayer;
  readonly library: HostLibrary;
  readonly settings: HostSettingsState;
  network: HostNetwork;
  /** Wakeup callbacks for the active hub connection. */
  link: {
    reconnect: () => void;
    focus: () => void;
  } | null;
}

/**
 * Long-lived host playback controller. Manages one active account/profile scope at a time;
 * opening a different scope stops the previous `HostPlayer` and starts a new one.
 */
export class HostSession {
  readonly #bridge: HostBridge;
  readonly #options: HostSessionOptions;
  readonly #listeners = new Map<string, Set<(payload: never) => void>>();
  readonly #artwork = new Map<string, string>();
  readonly #libraryWaits = new Set<() => void>();
  readonly #sending = new Map<string, Promise<void>>();
  #open: Open | null = null;
  /** Serialized queue of incoming host/page operations so commands run in arrival order. */
  #work = Promise.resolve();
  /** Whether a deferred `#changed()` notification flush is already scheduled. */
  #telling = false;
  #tellAgain = false;
  #remembered: string | null = null;
  #pulling: Promise<void> = Promise.resolve();
  /** Cached JSON serialization of the last saved queue to avoid re-stringifying unchanged queues. */
  #queueJson: {
    queue: PlaybackQueueWire;
    json: string;
  } | null = null;

  constructor(bridge: HostBridge, options: HostSessionOptions) {
    this.#bridge = bridge;
    this.#options = options;
  }

  receive(event: HostEvent): void {
    switch (event.from) {
      case "page":
        this.#next(() => this.#obey(event.message));
        return;
      case "resume":
        this.#next(() => this.#resume());
        return;
      case "closed":
        this.#next(() => this.#closed());
        return;
      case "network": {
        const { online, type } = event.network;
        this.#next(() =>
          this.#obey({
            type: "network",
            network: {
              online,
              prefetch: prefetchCount({
                connection: {
                  type,
                },
              }),
            },
          }),
        );
        return;
      }
      case "player":
        for (const listener of this.#listeners.get(event.event) ?? []) {
          listener(event.payload as never);
        }
        this.#changed();
        return;
      case "library": {
        const { scope, library } = this.#open ?? {};
        if (scope?.account === event.account && scope.profile === event.profile) {
          library?.changed();
          for (const ready of this.#libraryWaits) {
            ready();
          }
          this.#changed();
        }
      }
    }
  }

  #next(work: () => Promise<void>): void {
    this.#work = this.#work
      .then(work)
      .catch((error: unknown) => {
        console.error("The player could not follow", error);
      })
      .finally(() => this.#changed());
  }

  /**
   * Reopens the last active scope without a page. Starts offline first so already-playing audio
   * (e.g. from a headset) is adopted immediately before contacting the hub.
   */
  async #resume(): Promise<void> {
    const json = this.#open ? null : this.#bridge.loadOpening();
    if (!json) {
      return;
    }
    const opening = JSON.parse(json) as OpenMessage;
    await this.#openScope({
      ...opening,
      network: {
        ...opening.network,
        online: false,
      },
    });
    const open = this.#open;
    if (open) {
      open.network = {
        ...open.network,
        online: true,
      };
    }
  }

  /** Stops playback when the app closes unless background playback is enabled; keeps opening for headset resume. */
  async #closed(): Promise<void> {
    const open = this.#open;
    if (!open || this.#bridge.playsWhenClosed()) {
      return;
    }
    this.#open = null;
    await open.player.leave(true);
    await this.#bridge.invoke("playback_end", {});
  }

  /** Persists the current scope opening so `#resume` can restore it without a page. */
  #remember({ opening, settings, network }: Open): void {
    const json = JSON.stringify({
      ...opening,
      settings: settings.current,
      network,
    });
    if (json !== this.#remembered) {
      this.#remembered = json;
      this.#bridge.saveOpening(opening.account, opening.profile, json);
    }
  }

  async #obey(message: PageMessage): Promise<void> {
    if (message.type === "open") {
      await this.#openScope(message);
      return;
    }
    const open = this.#open;
    if (!open) {
      return;
    }
    const { player, settings } = open;
    switch (message.type) {
      case "close":
        this.#open = null;
        this.#remembered = null;
        this.#bridge.forgetOpening();
        await player.leave();
        return;
      case "settings":
        settings.update(message.settings);
        this.#remember(open);
        return;
      case "network":
        open.network = message.network;
        this.#remember(open);
        if (message.network.online) {
          open.link?.reconnect();
          void player.sendHistory();
        }
        return;
      case "command":
        await this.#libraryPresent(open);
        // Do not await: a slow track load must not block subsequent commands.
        void player.command(message.command);
        return;
      case "transfer":
        void player.transfer(message.deviceId);
        return;
      case "volume":
        settings.volumeChosen(message.volume);
        player.setOwnVolume(message.volume);
        return;
      case "rename":
        player.renameDevice(message.name);
        this.#remember(open);
        return;
      case "focus":
        open.link?.focus();
        return;
      case "artwork":
        this.#artwork.delete(message.id);
        this.#artwork.set(message.id, message.url);
        if (this.#artwork.size > KEPT_ARTWORK) {
          this.#artwork.delete(this.#artwork.keys().next().value as string);
        }
        return;
      case "history": {
        const sent = message.finish ? player.finishHistory() : player.sendHistory();
        void sent.finally(() =>
          this.#publish(open.scope, {
            type: "done",
            id: message.id,
          }),
        );
      }
    }
  }

  async #openScope(opening: OpenMessage): Promise<void> {
    const { account, profile, user, deviceId, settings, network } = opening;
    const now = this.#open;
    this.#tellAgain = true;
    if (
      now?.scope.account === account &&
      now.scope.profile === profile &&
      now.opening.user.id === user.id &&
      now.opening.deviceId === deviceId
    ) {
      // Another page opened for the same scope; keep playback running.
      now.settings.opened(settings);
      now.network = network;
      this.#remember(now);
      if (network.online) {
        now.link?.reconnect();
      }
      return;
    }
    this.#open = null;
    await now?.player.leave();

    const scope = { account, profile };
    const library = new HostLibrary(this.#bridge, scope);
    const device = new HostSettingsState(settings, (volume) => {
      this.#publish(scope, {
        type: "volume",
        volume,
      });
      this.#remember(open);
    });
    const host: PlayerCoreHost = {
      user,
      library,
      device,
      libraryChanged: (revision) => {
        const heard = this.#publish(scope, {
          type: "library",
          revision,
        });
        if (!heard) {
          void this.#pullLibrary(scope, revision);
        }
      },
      jobsChanged: () =>
        this.#publish(scope, {
          type: "jobs",
        }),
    };
    const open: Open = {
      scope,
      opening,
      library,
      settings: device,
      network,
      link: null,
      player: new HostPlayer(
        host,
        this.#environment(opening, () => open),
      ),
    };
    await open.player.start();
    this.#open = open;
    this.#remember(open);
    await open.player.restore();
    await open.player.connect();
  }

  /**
   * Syncs the host's local library cache when no page is open to do so. Requests are serialized
   * so queued notifications skip redundant syncs once the revision is already up to date.
   */
  #pullLibrary(scope: HostScope, revision: number | null): Promise<void> {
    this.#pulling = this.#pulling
      .then(async () => {
        const kept = this.#bridge.libraryRevision(scope.account, scope.profile);
        if (kept !== null && (revision === null || revision > kept)) {
          await this.#options.api(scope).request(`/library/sync?after=${String(kept)}`);
        }
      })
      .catch(() => {});
    return this.#pulling;
  }

  /** Waits for the host library cache to become available if a command arrives right after sign-in. */
  #libraryPresent({ library }: Open): Promise<void> | void {
    if (library.present) {
      return;
    }
    return new Promise((resolve) => {
      const ready = () => {
        clearTimeout(timer);
        this.#libraryWaits.delete(ready);
        resolve();
      };
      const timer = setTimeout(ready, LIBRARY_WAIT_MILLIS);
      this.#libraryWaits.add(ready);
    });
  }

  #environment(opening: OpenMessage, open: () => Open): PlayerEnvironment {
    const { account, profile } = opening;
    const bridge = this.#bridge;
    const api = this.#options.api(opening);
    return {
      cell: plainCell,
      failed: (failure) => {
        this.#publish(
          { account, profile },
          {
            type: "failure",
            failure,
          },
        );
      },
      deviceKind: opening.deviceKind,
      deviceId: () => opening.deviceId,
      isOnline: () => open().network.online,

      openBackend: async () => {
        const backend = new NativePlaybackBackend(
          {
            account,
            profile: profile === "owner" ? null : profile,
          },
          this.#nativePlayer,
        );
        await backend.initialise();
        return backend;
      },
      silent: false,
      resolveSource: (source) => source,
      offlineUrl: (trackId) => bridge.savedTrack(account, profile, trackId) ?? undefined,
      readyArtwork: ({ artwork }) =>
        artwork && this.#artwork.has(artwork.id) ? `${READY_ARTWORK}${artwork.id}` : undefined,
      prefetchCount: () => open().network.prefetch,
      // No-op: the native player manages system media controls directly from loaded media.
      showInSystemControls: () => {},

      openLink: (_userId, handlers) => {
        const connect =
          this.#options.connect ?? ((...[to, on, wakeups]) => new PlaybackConnect(to, on, wakeups));
        return connect(api, this.#watched(handlers), (link) => {
          open().link = link;
          return () => {
            open().link = null;
          };
        });
      },

      loadPlayer: async (_userId, resolve) => {
        if (this.#open !== open()) {
          // Scope is closing; do not restore offline state during teardown.
          return null;
        }
        const json = bridge.loadPlayer(account, profile);
        const saved = json ? (JSON.parse(json) as SavedPlayerSnapshot) : null;
        const queue = PlaybackQueueSchema.safeParse(saved?.queue);
        if (!saved || !queue.success) {
          return null;
        }
        return {
          ...saved,
          shared: sharedQueueFromWire(queue.data, resolve),
        };
      },
      savePlayer: async (_userId, snapshot) => {
        bridge.savePlayer(account, profile, this.#playerJson(snapshot));
      },

      // No-op: only this host process writes play records, and the native host finalizes crashed ones.
      holdPlay: () => () => {},
      savePlay: async (_userId, play, isOpen) => {
        bridge.savePlay(account, profile, play.id, JSON.stringify(play), isOpen);
      },
      sendPlays: () => this.#sendPlays(opening, api),
    };
  }

  #playerJson({ queue, ...rest }: SavedPlayerSnapshot): string {
    if (this.#queueJson?.queue !== queue) {
      this.#queueJson = {
        queue,
        json: JSON.stringify(queue),
      };
    }
    return `{"queue":${this.#queueJson.json},${JSON.stringify(rest).slice(1)}`;
  }

  /** Uploads pending play records sequentially per scope, chaining concurrent calls. */
  #sendPlays(scope: HostScope, api: ApiTransport): Promise<void> {
    const key = `${scope.account}/${scope.profile}`;
    const sending = (this.#sending.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const { account, profile } = scope;
        for (;;) {
          const plays = JSON.parse(
            this.#bridge.waitingPlays(account, profile, PLAY_BATCH),
          ) as Play[];
          if (plays.length === 0 || !(await postPlays(api, plays))) {
            return;
          }
          this.#bridge.removePlays(
            account,
            profile,
            plays.map(({ id }) => id),
          );
        }
      });
    this.#sending.set(key, sending);
    return sending;
  }

  readonly #nativePlayer: NativePlayerHost = {
    invoke: async (command, args = {}) => {
      try {
        return (await this.#bridge.invoke(command, this.#withArtwork(args))) as never;
      } finally {
        this.#changed();
      }
    },
    listen: (event, handler) => {
      const listeners = this.#listeners.get(event) ?? new Set();
      this.#listeners.set(event, listeners);
      listeners.add(handler);
      return Promise.resolve(() => {
        listeners.delete(handler);
      });
    },
  };

  /** Replaces `ready:<id>` artwork placeholders in native player args with cached data URLs. */
  #withArtwork(args: Record<string, unknown>): Record<string, unknown> {
    interface Media {
      artwork?: string | undefined;
    }
    const filled = (media: Media): Media => {
      const id = media.artwork?.startsWith(READY_ARTWORK)
        ? media.artwork.slice(READY_ARTWORK.length)
        : null;
      if (id === null) {
        return media;
      }
      return {
        ...media,
        artwork: this.#artwork.get(id),
      };
    };
    const next = args["next"] as { media: Media } | null | undefined;
    if (next) {
      return {
        ...args,
        next: {
          ...next,
          media: filled(next.media),
        },
      };
    }
    const remote = args["remote"] as { media: Media } | null | undefined;
    if (remote) {
      return {
        ...args,
        remote: {
          ...remote,
          media: filled(remote.media),
        },
      };
    }
    const media = args["media"] as Media | Media[] | undefined;
    if (!media || Array.isArray(media)) {
      return args;
    }
    return {
      ...args,
      media: filled(media),
    };
  }

  /** Wraps hub connection handlers so state changes schedule a `#changed()` flush to pages. */
  #watched(handlers: PlaybackConnectHandlers): PlaybackConnectHandlers {
    const then =
      <Args extends unknown[]>(handler: (...args: Args) => void) =>
      (...args: Args) => {
        handler(...args);
        this.#changed();
      };
    return {
      device: () => handlers.device(),
      onConnection: then((state) => {
        handlers.onConnection(state);
        if (state === "connected") {
          // Retry uploading any play history queued while offline.
          void this.#open?.player.sendHistory();
        }
      }),
      onDevices: then((devices) => handlers.onDevices(devices)),
      onSession: then((session) => handlers.onSession(session)),
      onActivate: then((session, command) => handlers.onActivate(session, command)),
      onDeactivate: then(() => handlers.onDeactivate()),
      onCommand: then((command) => handlers.onCommand(command)),
      onLibrary: (revision) => handlers.onLibrary(revision),
      onJobs: () => handlers.onJobs(),
    };
  }

  /**
   * Schedules a deferred sync of backend followers and page view updates. Because the host has no
   * reactive effects, all state mutations funnel through here.
   */
  #changed(): void {
    if (this.#telling) {
      return;
    }
    this.#telling = true;
    setTimeout(() => {
      this.#telling = false;
      const open = this.#open;
      if (!open) {
        return;
      }
      open.player.follow();
      const again = this.#tellAgain;
      this.#tellAgain = false;
      const view = open.player.view(again);
      if (view) {
        this.#publish(open.scope, view);
      }
    }, 0);
  }

  /** Publishes a scoped message to open pages; returns true if any page received it. */
  #publish({ account, profile }: HostScope, message: DistributiveOmit<HostMessage>): boolean {
    return this.#bridge.publish(
      JSON.stringify({
        account,
        profile,
        ...message,
      }),
    );
  }
}

type DistributiveOmit<Message> = Message extends unknown ? Omit<Message, keyof HostScope> : never;

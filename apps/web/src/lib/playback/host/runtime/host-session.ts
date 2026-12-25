import type { ApiTransport } from "@streamist/client/api-transport";
import { NativePlaybackBackend, type NativePlayerHost } from "@streamist/client/native-playback";
import {
  PLAY_BATCH,
  PlaybackQueueSchema,
  sharedQueueFromWire,
  type Play,
  type PlaybackQueueWire,
} from "@streamist/core";

import type { UiMessage } from "#lib/i18n.ts";
import {
  PlaybackConnect,
  type PlaybackConnectHandlers,
  type PlaybackLink,
  type PlaybackWakeups,
} from "#lib/playback/playback-connect.ts";
import { plainCell } from "#lib/playback/player/cell.ts";
import type { PlayerCoreHost, PlayerEnvironment } from "#lib/playback/player/environment.ts";
import type { SavedPlayerSnapshot } from "#lib/playback/player/persistence.ts";
import { postPlays } from "#lib/playback/plays-api.ts";
import { prefetchCount } from "#lib/playback/prefetch.ts";

import type { HostMessage, HostNetwork, HostScope, OpenMessage, PageMessage } from "../protocol.ts";
import type { HostBridge, HostEvent } from "./bridge.ts";
import { HostLibrary } from "./host-library.ts";
import { HostPlayer } from "./host-player.ts";
import { HostSettingsState } from "./host-settings.ts";

/** Converted artwork is named in the media, and only put in where the native player takes it. */
const READY_ARTWORK = "ready:";
const KEPT_ARTWORK = 16;

/** How long a command waits for the library that the host reads after a sign-in. */
const LIBRARY_WAIT_MILLIS = 20_000;

export interface HostSessionOptions {
  /** The API as the scope reaches it through the host. */
  api(scope: HostScope): ApiTransport;
  /** Opens the connection to the account's hub. */
  connect?: (
    api: ApiTransport,
    handlers: PlaybackConnectHandlers,
    wakeups: PlaybackWakeups,
  ) => PlaybackLink;
}

/** The playback of the account and profile that is open: the player and what it runs in. */
interface Open {
  readonly scope: HostScope;
  readonly opening: OpenMessage;
  readonly player: HostPlayer;
  readonly library: HostLibrary;
  readonly settings: HostSettingsState;
  network: HostNetwork;
  /** The connection to the hub, to try again at once. */
  link: {
    reconnect: () => void;
    focus: () => void;
  } | null;
}

/**
 * The player of the app, which lives as long as the app does. It belongs to the account and
 * profile opened last: opening another stops it and starts one for that.
 */
export class HostSession {
  readonly #bridge: HostBridge;
  readonly #options: HostSessionOptions;
  readonly #listeners = new Map<string, Set<(payload: never) => void>>();
  readonly #artwork = new Map<string, string>();
  readonly #libraryWaits = new Set<() => void>();
  readonly #sending = new Map<string, Promise<void>>();
  #open: Open | null = null;
  /** What the pages said, in turn: what comes after an opening is for the player it opens. */
  #work = Promise.resolve();
  /** Whether the native player and the pages are about to be told what changed. */
  #telling = false;
  #tellAgain = false;
  #remembered: string | null = null;
  #pulling: Promise<void> = Promise.resolve();
  /** The queue's JSON, which is large and seldom changes, as it is saved every few seconds. */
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
   * Opens what the last page had open. The hub is only asked afterwards: music that sounds
   * already goes on at once, as while the hub cannot be reached.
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
    const open = this.#open as Open | null;
    if (open) {
      open.network = {
        ...open.network,
        online: true,
      };
    }
  }

  /** Stops with the app, if the user wants that. What was open is remembered for a headset. */
  async #closed(): Promise<void> {
    const open = this.#open;
    if (!open || this.#bridge.playsWhenClosed()) {
      return;
    }
    this.#open = null;
    await open.player.leave(true);
    await this.#bridge.invoke("playback_end", {});
  }

  /** Remembers what is open, for `#resume`. */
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
        // Not awaited: a track that loads slowly must not hold up the next command.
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
      // Another page of the same: the music plays on.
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
    const publish = (message: UiMessage | null) => {
      if (message) {
        this.#publish(scope, {
          type: "error",
          error: message,
        });
      }
    };
    const host: PlayerCoreHost = {
      user,
      library,
      device,
      get error() {
        return null;
      },
      set error(message) {
        publish(message);
      },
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
   * Has the host keep up with the library while no page does: the forwarder of the API keeps what
   * passes. Notices that come meanwhile find the library new enough once it is their turn.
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

  /** After a sign-in, the page may ask for a track before the host has the library. */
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
      // The native player shows what it has loaded.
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
          // Leaving the hub looks like losing it, but nothing is to be restored for this one.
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

      // Only this player keeps plays here, and the host ends those that a crash left open.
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

  /** Sends the plays that wait, one round at a time; a call meanwhile starts another after it. */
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

  /** Puts the artwork that `readyArtwork` named into the media a command has. */
  #withArtwork(args: Record<string, unknown>): Record<string, unknown> {
    interface Media {
      artwork?: string;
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

  /** The handlers of a connection to the hub, after which the pages may have to hear of it. */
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
          // What could not be sent before can be now.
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
   * Something may have changed. Everything that changes the player passes here, as nothing runs
   * effects in the host: the backend and the pages are told once what follows from it is done.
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

  /** Tells the pages, and answers whether there is one. */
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

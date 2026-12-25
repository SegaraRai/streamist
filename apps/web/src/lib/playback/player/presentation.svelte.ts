import type { Track } from "@streamist/client";

import type { FullPlayerView } from "../full-player.ts";
import {
  createPlaybackPresentationModel,
  transitionPlaybackPresentation,
  type PlaybackPresentationActions,
  type PlaybackPresentationMode,
  type PlaybackPresentationSnapshot,
  type PlaybackSourceContext,
} from "./playback-presentation.ts";

export type PresentationActions = Omit<PlaybackPresentationActions<Track>, "transition">;

/**
 * UI presentation state for the player shell: panel visibility, active sidebar tab, full-player
 * view transition state, and the shared presentation model consumed by playback components.
 */
export class PlayerPresentation {
  mode = $state<PlaybackPresentationMode>("compact");
  panelView = $state<"now-playing" | "queue" | "history">("now-playing");
  viewTransitionTarget = $state<"player" | "sidebar" | null>(null);
  returnUrl = $state<string | null>(null);
  sourceContext = $state<PlaybackSourceContext>({
    kind: "library",
    title: "Your library",
  });

  readonly model: ReturnType<typeof createPlaybackPresentationModel<Track>>;

  /** Opens the full player over the page; set while the player bar shows. */
  openFullPlayer: ((view?: FullPlayerView) => void) | null = null;
  /** Puts the full player away; set while it shows. */
  dismissFullPlayer: (() => void) | null = null;
  /** Turns the lyrics of the full player on and off, while it is open. */
  toggleFullPlayerLyrics: (() => void) | null = null;

  constructor(
    snapshot: () => Omit<PlaybackPresentationSnapshot<Track>, "mode" | "sourceContext">,
    actions: PresentationActions,
  ) {
    this.model = createPlaybackPresentationModel<Track>({
      snapshot: () => ({
        ...snapshot(),
        sourceContext: this.sourceContext,
        mode: this.mode,
      }),
      actions: {
        ...actions,
        transition: (transition) => {
          this.mode = transitionPlaybackPresentation(this.mode, transition);
        },
      },
    });
  }

  get queueOpen(): boolean {
    return this.mode === "desktop-panel";
  }

  set queueOpen(open: boolean) {
    this.mode = open ? "desktop-panel" : "compact";
  }

  /** Shows a view of the playback panel, or closes it if that view is already open. */
  togglePanel(view: "now-playing" | "queue") {
    if (this.queueOpen && this.panelView === view) {
      this.queueOpen = false;
      return;
    }
    this.panelView = view;
    this.queueOpen = true;
  }
}

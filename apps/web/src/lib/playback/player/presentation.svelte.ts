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

  /** Callback to open the full-screen player sheet; registered while the player bar is mounted. */
  openFullPlayer: ((view?: FullPlayerView) => void) | null = null;
  /** Callback to dismiss the full-screen player; registered while the full player is mounted. */
  dismissFullPlayer: (() => void) | null = null;
  /** Callback to toggle the lyrics view inside the open full-screen player. */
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

  /** Opens the specified sidebar panel view, or closes the sidebar if that view is already active. */
  togglePanel(view: "now-playing" | "queue") {
    if (this.queueOpen && this.panelView === view) {
      this.queueOpen = false;
      return;
    }
    this.panelView = view;
    this.queueOpen = true;
  }
}

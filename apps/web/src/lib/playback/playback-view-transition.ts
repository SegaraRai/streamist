type ViewTransitionLike = { finished: Promise<void> };

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => Promise<void>) => ViewTransitionLike;
};

let playbackTransitionRunning = false;

export function isPlaybackViewTransitionRunning(): boolean {
  return playbackTransitionRunning;
}

export async function runPlaybackViewTransition(update: () => Promise<void>): Promise<void> {
  if (typeof document === "undefined") {
    await update();
    return;
  }

  const transitionDocument = document as ViewTransitionDocument;
  if (
    !transitionDocument.startViewTransition ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    await update();
    return;
  }

  let updateStarted = false;
  playbackTransitionRunning = true;
  try {
    const transition = transitionDocument.startViewTransition(async () => {
      updateStarted = true;
      await update();
    });
    await transition.finished;
  } catch {
    if (!updateStarted) {
      await update();
    }
  } finally {
    playbackTransitionRunning = false;
  }
}

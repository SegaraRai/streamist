import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";

import { getTrash } from "./trash.ts";

/** Debounce delay (ms) to coalesce rapid deletions into a single trash refresh. */
const PAUSE_MS = 1000;

/** Cached trash contents, invalidated when the library changes. */
export const trashOf = perApp((app) => {
  const trash = new OneAnswer(() => getTrash(app.client), {
    pause: PAUSE_MS,
  });
  app.library.follow(trash);
  return trash;
});

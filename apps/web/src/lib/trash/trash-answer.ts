import { OneAnswer } from "#lib/loading/one-answer.svelte.ts";
import { perApp } from "#lib/loading/per-app.ts";

import { getTrash } from "./trash.ts";

/** Lets many deletions, here or on another device, be read once. */
const PAUSE_MS = 1000;

/** What is in the trash, which changes with the library. */
export const trashOf = perApp((app) => {
  const trash = new OneAnswer(() => getTrash(app.client), {
    pause: PAUSE_MS,
  });
  app.library.follow(trash);
  return trash;
});

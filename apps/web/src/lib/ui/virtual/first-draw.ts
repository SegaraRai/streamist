import { PART_LIST_LENGTH } from "@streamist/core/library-part";

/**
 * The screen the server draws for, which it cannot know: as high as a 4K monitor without scaling.
 * What is too much is taken away when the browser has measured, below what shows.
 */
export const UNMEASURED_VIEWPORT = 2160;

/** The most columns of cards that fit the widest page, as PART_LIST_LENGTH counts them too. */
export const MAX_COLUMNS = 12;

/*
 * A list is first drawn before it is measured. While the page hydrates that has to be what the
 * server sent; a list that opens later would only draw most of it to take it away again.
 */
let hydrated = false;

/** Called once the page runs in the browser. */
export function endHydration() {
  hydrated = true;
}

/** The height that a list of rows is first drawn for. */
export function firstViewportHeight(): number {
  return hydrated ? globalThis.innerHeight : UNMEASURED_VIEWPORT;
}

/** How many cards a grid first draws: one row tells the columns and about how high rows are. */
export function firstCardCount(): number {
  return hydrated ? MAX_COLUMNS : PART_LIST_LENGTH;
}

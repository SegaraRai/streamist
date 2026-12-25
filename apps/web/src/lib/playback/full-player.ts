import { style } from "stillwind/svelte";

/** What the full player shows: the artwork, or something about the track beside it. */
export type FullPlayerView = "artwork" | "lyrics" | "credits" | "file";

/** A wide screen shows the player to look at rather than to work, as a page of its own. */
export const WIDE_PLAYER_QUERY = `${style.media("wide-player")} and (height >= 36rem)`;

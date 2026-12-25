import { style } from "stillwind/svelte";

/** A wide screen shows the player to look at rather than to work, as a page of its own. */
export const WIDE_PLAYER_QUERY = `${style.media("wide-player")} and (height >= 36rem)`;

import { style } from "stillwind/svelte";

/** Active section displayed in the full-screen player. */
export type FullPlayerView = "artwork" | "lyrics" | "credits" | "file";

/** Media query selecting the wide showcase layout for the full-screen player. */
export const WIDE_PLAYER_QUERY = `${style.media("wide-player")} and (height >= 36rem)`;

import { FetchedTracks, type TrackSource } from "@streamist/player";
import { untrack } from "svelte";
import { SvelteMap } from "svelte/reactivity";

import { reactiveCell } from "#lib/playback/player/reactive-cell.svelte.ts";

/** Tracks for playback and for showing them one by one, to which components react. */
export class RemoteTracks extends FetchedTracks {
  constructor(source: TrackSource) {
    super(source, {
      step: 200,
      kept: 2_000,
      cell: reactiveCell,
      map: <K, V>() => new SvelteMap<K, V>(),
      untrack,
    });
  }
}

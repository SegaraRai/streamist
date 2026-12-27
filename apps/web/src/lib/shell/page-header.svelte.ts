import type { ArtworkSource } from "@streamist/client";

import type { PlaceholderArtworkKind } from "#lib/theme/placeholder-artwork.ts";

export type PageHeaderArtwork = {
  id: string;
  title: string;
  accent: string;
  artwork?: ArtworkSource | undefined;
  kind: Exclude<PlaceholderArtworkKind, "account">;
};

/**
 * Returns whether the page header should display artwork: always true for albums (using generated
 * placeholders when missing), and true for artists/playlists only when custom artwork exists.
 */
export function showsHeaderArtwork({
  kind,
  artwork,
}: Pick<PageHeaderArtwork, "artwork" | "kind">): boolean {
  return kind === "album" || artwork !== undefined;
}

export type PageHeaderInfo = {
  title: string;
  artwork?: PageHeaderArtwork | undefined;
};

export class PageHeaderState {
  info = $state<PageHeaderInfo>();
  sourceVisible = $state(true);
  #owner: symbol | undefined;

  register(owner: symbol, info: PageHeaderInfo) {
    this.#owner = owner;
    this.info = info;
    this.sourceVisible = true;
  }

  update(owner: symbol, info: PageHeaderInfo) {
    if (this.#owner === owner) {
      this.info = info;
    }
  }

  setSourceVisible(owner: symbol, visible: boolean) {
    if (this.#owner === owner) {
      this.sourceVisible = visible;
    }
  }

  unregister(owner: symbol) {
    if (this.#owner !== owner) {
      return;
    }
    this.#owner = undefined;
    this.info = undefined;
    this.sourceVisible = true;
  }
}

export const pageHeader = new PageHeaderState();
